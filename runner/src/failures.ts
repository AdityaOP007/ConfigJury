// The three failure types. They act only on app pods that this run created.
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

/** Causes the failure and returns the moment it happened. */
export async function causeFailure(failure: Failure, namespace: string, victim: Victim): Promise<number> {
  if (failure === "gentle") {
    const at = Date.now();
    await kubectl(["delete", "pod", victim.pod, "-n", namespace, "--grace-period=0", "--force", "--wait=false"]);
    return at;
  }
  // Process numbers are reused, so check again that this one is the app, in this
  // exact pod and container, in the same step as the kill.
  const output = await node(
    `grep -q "$2" "/proc/$1/cgroup" && grep -q "$3" "/proc/$1/cgroup" &&
     [ "$(tr '\\0' ' ' < "/proc/$1/cmdline")" = "node dist/index.js " ] &&
     date +%s%3N && kill -KILL "$1"`,
    victim.pid, victim.containerId, victim.uid.replaceAll("-", "_"),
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
