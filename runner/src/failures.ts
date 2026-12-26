// The three failure types. They act only on app pods that this run created.
import { setTimeout as sleep } from "node:timers/promises";
import { CLUSTER, kubectl, run } from "../../scripts/lib.mjs";

export const FAILURES = ["none", "gentle", "crash"] as const;
export type Failure = (typeof FAILURES)[number];

const node = (script: string, ...args: string[]): Promise<string> =>
  run("docker", ["exec", `${CLUSTER}-control-plane`, "sh", "-c", script, "sh", ...args]);

export interface Victim {
  pod: string;
  uid: string;
  containerId: string;
  /** The app's process number on the node. */
  pid: string;
}

/**
 * Finds the app process on the kind node. Inside its own container the app is
 * process 1, which Linux protects from SIGKILL sent from inside. From the node it
 * is an ordinary process.
 */
export async function findVictim(namespace: string, pod: any): Promise<Victim> {
  const isApp = pod.metadata.labels["app.kubernetes.io/name"] === "sample-app";
  if (pod.metadata.namespace !== namespace || !namespace.startsWith("configjury-run-") || !isApp) {
    throw new Error(`refusing to harm ${pod.metadata.namespace}/${pod.metadata.name}`);
  }
  const containerId = String(pod.status.containerStatuses[0].containerID).replace("containerd://", "");
  const pid = (await node(`crictl inspect -o go-template --template '{{.info.pid}}' "$1"`, containerId)).trim();
  if (!/^[1-9]\d+$/.test(pid)) throw new Error(`no process found for ${pod.metadata.name}`);
  return { pod: pod.metadata.name, uid: pod.metadata.uid, containerId, pid };
}

/**
 * Finds in the node's log when Kubernetes last changed the pod's state. For a pod that
 * has been running quietly, that is the moment it was reported ready.
 */
export async function readyMoment(uid: string): Promise<number> {
  const line = await node(`journalctl -u kubelet --since "-10min" --no-pager -o short-unix | grep "Pod update broadcasted" | grep "$1" | tail -1`, uid);
  const seconds = Number(line.split(" ")[0]);
  if (!(seconds > 0)) throw new Error("the node's log does not say when the pod became ready");
  return Math.round(seconds * 1000);
}

// From starting kubectl until the app is told to stop, as measured in Phase 2.
const KUBECTL_MS = 36;
const EARLY_MS = 1500;

/** Causes the failure at the target moment and returns the moment it really happened. */
export async function causeFailure(failure: Failure, namespace: string, victim: Victim, target: number, signal: AbortSignal): Promise<number> {
  const waitUntil = (moment: number) => sleep(Math.max(0, moment - Date.now()), undefined, { signal });
  if (failure === "gentle") {
    await waitUntil(target - KUBECTL_MS);
    await kubectl(["delete", "pod", victim.pod, "-n", namespace, "--grace-period=0", "--force", "--wait=false"]);
    // The node's log has the exact moment at which the app was told to stop.
    for (let attempt = 0; attempt < 10; attempt++) {
      const line = await node(`journalctl -u containerd --since "-1min" --no-pager -o short-unix | grep "StopContainer for" | grep "$1" | head -1`, victim.containerId);
      if (line) return Math.round(Number(line.split(" ")[0]) * 1000);
      await sleep(200, undefined, { signal });
    }
    throw new Error("the node's log does not say when the app was told to stop");
  }
  // Start early and let the node itself wait, so starting docker costs no time.
  await waitUntil(target - EARLY_MS);
  // Process numbers are reused, so check again that this one is the app, in this
  // exact pod and container, in the same step as the kill.
  const output = await node(
    `sleep "$(awk -v now="$(date +%s%3N)" -v at="$4" 'BEGIN { d = (at - now) / 1000; print (d > 0 ? d : 0) }')"
     grep -q "$2" "/proc/$1/cgroup" && grep -q "$3" "/proc/$1/cgroup" &&
     [ "$(tr '\\0' ' ' < "/proc/$1/cmdline")" = "node dist/index.js " ] &&
     date +%s%3N && kill -KILL "$1"`,
    victim.pid, victim.containerId, victim.uid.replaceAll("-", "_"), String(target),
  );
  return Number(output.trim());
}

export interface CrashProof {
  exitCode: number | null;
  reason: string | null;
  restarts: number;
  shutdownMessage: boolean;
}

/** Collects the evidence that the app was really killed. */
export function crashProof(pod: any, victim: Victim, victimLog: string): CrashProof {
  const status = pod?.status.containerStatuses?.[0];
  const ended = [status?.lastState?.terminated, status?.state?.terminated].find(
    (state) => state?.containerID === `containerd://${victim.containerId}`,
  );
  return {
    exitCode: ended?.exitCode ?? null,
    reason: ended?.reason ?? null,
    restarts: status?.restartCount ?? 0,
    shutdownMessage: /SIGTERM received|Shutdown complete/.test(victimLog),
  };
}

export function crashProblems(proof: CrashProof): string[] {
  const problems: string[] = [];
  if (proof.exitCode !== 137) problems.push(`the crash is not proven: exit code ${proof.exitCode}, expected 137`);
  if (proof.reason === "OOMKilled") problems.push("the app ran out of memory instead of being killed by the test");
  if (proof.restarts !== 1) problems.push(`expected exactly 1 restart after the crash, saw ${proof.restarts}`);
  if (proof.shutdownMessage) problems.push("the app logged a clean shutdown, so this was not a sudden crash");
  return problems;
}
