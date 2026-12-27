// The failure types. They act only on pods that this run created.
import { setTimeout as sleep } from "node:timers/promises";
import { CLUSTER, kubectl, run } from "../../scripts/lib.mjs";
import type { Probe } from "./chart.ts";

export const FAILURES = ["none", "gentle", "crash", "freeze", "stall"] as const;
export type Failure = (typeof FAILURES)[number];

/** The failure comes at the first planned moment after this much load. */
export const FAILURE_AFTER_MS = 30_000;
/** Moments are counted in this beat. Only for a freeze it is another one: the slowest probe's period. */
export const BEAT_MS = 1000;
/** How long the orders table stays locked: three times the app's time limit. */
export const STALL_SECONDS = 15;

/** What decides how long a run lasts. */
export interface Timing {
  readiness: Probe | null;
  liveness: Probe | null;
  graceSeconds: number;
  /** Usual time from a container's start until it is ready, as measured by "app check". */
  readyMs?: number | null;
}

/** How long the load must last, so that there is time to recover. The same for all versions of a failure. */
export function loadSeconds(failure: Failure, { readiness, liveness, graceSeconds, readyMs }: Timing): number {
  const start = FAILURE_AFTER_MS / 1000;
  if (failure === "freeze") {
    const latest = start + Math.max(readiness?.periodSeconds ?? 0, liveness?.periodSeconds ?? 0);
    // The first failed check starts up to one period later, and the last one still has to time out.
    const noticed = (p: Probe) => p.periodSeconds * p.failureThreshold + p.timeoutSeconds;
    if (!liveness) return latest + noticed(readiness!) + 10; // Nothing restarts it, so there is no recovery to wait for.
    const startAgain = Math.max(3 + (readiness?.periodSeconds ?? 0), Math.ceil((readyMs ?? 0) / 1000) + 1);
    return latest + Math.max(noticed(liveness), readiness ? noticed(readiness) : 0) + graceSeconds + startAgain + 10;
  }
  if (failure === "stall") return start + 1 + STALL_SECONDS + 5 + 9; // The shop's own time limit is 5 seconds.
  return 90;
}

const node = (script: string, ...args: string[]): Promise<string> =>
  run("docker", ["exec", `${CLUSTER}-control-plane`, "sh", "-c", script, "sh", ...args]);

export interface Victim {
  pod: string;
  uid: string;
  containerId: string;
  /** The app's process number on the node. */
  pid: string;
  /** When the process began and what it is, to be sure later that the number was not reused. */
  identity: string;
}

// Its start time and a checksum of its command. A reused number would have another start time.
const IDENTITY = `echo "$(sed 's/.*) //' "/proc/$1/stat" | cut -d' ' -f20) $(sha256sum < "/proc/$1/cmdline" | cut -c1-16)"`;

/**
 * Finds the app process on the kind node. Inside its own container the app is
 * process 1, which Linux protects from SIGKILL sent from inside. From the node it
 * is an ordinary process.
 */
export async function findVictim(namespace: string, pod: any, isApp: boolean, container: string): Promise<Victim> {
  if (pod.metadata.namespace !== namespace || !namespace.startsWith("configjury-run-") || !isApp) {
    throw new Error(`refusing to harm ${pod.metadata.namespace}/${pod.metadata.name}`);
  }
  const containerId = String(pod.status.containerStatuses.find((c: any) => c.name === container).containerID).replace("containerd://", "");
  const pid = (await node(`crictl inspect -o go-template --template '{{.info.pid}}' "$1"`, containerId)).trim();
  if (!/^[1-9]\d+$/.test(pid)) throw new Error(`no process found for ${pod.metadata.name}`);
  const identity = (await node(IDENTITY, pid)).trim();
  if (!identity) throw new Error(`no process found for ${pod.metadata.name}`);
  return { pod: pod.metadata.name, uid: pod.metadata.uid, containerId, pid, identity };
}

/**
 * Finds in the node's log when Kubernetes last changed the pod's state. For a pod that
 * has been running quietly, that is the moment it was reported ready. Its readiness checks
 * repeat from that moment on, every 5 seconds.
 */
export async function readyMoment(uid: string): Promise<number> {
  const line = await node(`journalctl -u kubelet --since "-10min" --no-pager -o short-unix | grep "Pod update broadcasted" | grep "$1" | tail -1`, uid);
  const seconds = Number(line.split(" ")[0]);
  if (!(seconds > 0)) throw new Error("the node's log does not say when the pod became ready");
  return Math.round(seconds * 1000);
}

/**
 * When a container was started. Without a readiness probe, "ready" only means "started". The
 * liveness checks repeat from that start. So such a copy is counted from its start plus the time
 * the app usually needs to become ready. Then all copies freeze at the same point of those checks.
 */
export async function containerStart(containerId: string): Promise<number> {
  const line = await node(`journalctl -u containerd --since "-10min" --no-pager -o short-unix | grep "StartContainer for" | grep "$1" | grep "returns successfully" | head -1`, containerId);
  const seconds = Number(line.split(" ")[0]);
  if (!(seconds > 0)) throw new Error("the node's log does not say when the container was started");
  return Math.round(seconds * 1000);
}

// From starting kubectl until the app is told to stop, as measured in Phase 2.
const KUBECTL_MS = 36;
const EARLY_MS = 1500;

// Stops every process of the container, the first one first. Twice, in case one was just being made.
const STOP_ALL = `kill -STOP "$1"; for i in 1 2; do for p in $(cat "/sys/fs/cgroup$(cut -d: -f3 "/proc/$1/cgroup")/cgroup.procs"); do kill -STOP "$p" 2>/dev/null; done; done; true`;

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
  if (failure !== "crash" && failure !== "freeze") throw new Error(`"${failure}" is not done to a pod`);
  // Start early and let the node itself wait, so starting docker costs no time.
  await waitUntil(target - EARLY_MS);
  // Process numbers are reused, so check again that this one is the app, in this
  // exact pod and container, in the same step as the kill.
  const output = await node(
    `sleep "$(awk -v now="$(date +%s%3N)" -v at="$4" 'BEGIN { d = (at - now) / 1000; print (d > 0 ? d : 0) }')"
     grep -q "$2" "/proc/$1/cgroup" && grep -q "$3" "/proc/$1/cgroup" &&
     [ "$(${IDENTITY})" = "$6" ] &&
     date +%s%3N && if [ "$5" = -STOP ]; then ${STOP_ALL}; else kill "$5" "$1"; fi`,
    victim.pid, victim.containerId, victim.uid.replaceAll("-", "_"), String(target), failure === "freeze" ? "-STOP" : "-KILL", victim.identity,
  );
  return Number(output.trim());
}

/** One look at the frozen process, from the node. */
export interface FrozenSample {
  t: number;
  /** "T" is stopped. "gone" means the process does not exist any more. */
  state: string;
  /** How often it was given the CPU, and for how long. A stopped process stays at the same numbers. */
  switches: number;
  cpu: number;
}

export async function lookAtFrozen(victim: Victim): Promise<FrozenSample> {
  const text = await node(
    `date +%s%3N
     grep -q "$2" "/proc/$1/cgroup" 2>/dev/null || { echo "gone 0 0"; exit 0; }
     { awk '/^State:/{s=$2} /ctxt_switches:/{n+=$2} END{printf "%s %d ", (s == "" ? "gone" : s), n}' "/proc/$1/status"
       awk '{print $14+$15}' "/proc/$1/stat"; } 2>/dev/null || echo "gone 0 0"`,
    victim.pid, victim.containerId,
  );
  const [t, rest] = text.trim().split("\n");
  const [state, switches, cpu] = (rest ?? "gone 0 0").trim().split(/\s+/);
  return { t: Number(t), state: state === "Z" || state === "X" ? "gone" : state!, switches: Number(switches), cpu: Number(cpu ?? 0) };
}

export interface FreezeProof {
  stoppedSamples: number;
  /** Seconds after the freeze at which the process was first seen to be gone. */
  goneAfter: number | null;
  restarts: number;
  exitCode: number | null;
  /** Seconds after the freeze at which the frozen, still running copy left the Service. */
  leftServiceAfter: number | null;
}

export function freezeProof(samples: FrozenSample[], frozenAt: number, container: any, before: number, victim: Victim, leftServiceAt: number | null): FreezeProof {
  const gone = samples.find((s) => s.state === "gone");
  const { exitCode, restarts } = crashProof(container, before, victim, "");
  const after = (t: number | null | undefined) => (t ? (t - frozenAt) / 1000 : null);
  return { stoppedSamples: samples.filter((s) => s.state === "T").length, goneAfter: after(gone?.t), restarts, exitCode, leftServiceAfter: after(leftServiceAt) };
}

export function freezeProblems(samples: FrozenSample[]): string[] {
  const end = samples.findIndex((s) => s.state === "gone");
  // The last look before the end may catch the process while it is being killed.
  const alive = end < 0 ? samples : samples.slice(0, Math.max(0, end - 1));
  if (alive.length < 5) return [`the freeze is not proven: the process was seen only ${alive.length} times`];
  const problems: string[] = [];
  if (alive.some((s) => s.state !== "T")) problems.push("the freeze is not proven: the process was not stopped all the time");
  if (alive.some((s) => s.switches !== alive[0]!.switches || s.cpu !== alive[0]!.cpu)) problems.push("the freeze is not proven: the process did some work");
  return problems;
}

export interface Stall {
  lockedAt: number;
  releasedAt: number;
}

/**
 * Locks the orders table at the target moment and returns after the lock has ended.
 * All steps are one message to the database, which finishes them by itself. So the lock
 * ends on time even if this program is killed in the middle.
 */
export async function stallDatabase(namespace: string, target: number, signal: AbortSignal): Promise<Stall> {
  if (!namespace.startsWith("configjury-run-")) throw new Error(`refusing to lock a table in ${namespace}`);
  await sleep(Math.max(0, target - 2 * EARLY_MS - Date.now()), undefined, { signal });
  const clock = "SELECT 'AT', round(extract(epoch FROM clock_timestamp()) * 1000)";
  const output = await kubectl(["exec", "-n", namespace, "deployment/sample-app-postgres", "--", "psql", "-U", "shop", "-d", "shop", "-qAt", "-F", " ", "-v", "ON_ERROR_STOP=1",
    "-c", `BEGIN; SELECT pg_sleep_until(to_timestamp(${target / 1000})); LOCK TABLE orders IN ACCESS EXCLUSIVE MODE; ${clock}; SELECT pg_sleep(${STALL_SECONDS}); ${clock}; COMMIT`]);
  const [lockedAt, releasedAt] = [...output.matchAll(/^AT (\d+)$/gm)].map((m) => Number(m[1]));
  if (!lockedAt || !releasedAt) throw new Error("the database did not say when the table was locked");
  return { lockedAt, releasedAt };
}

export function stallProblems({ lockedAt, releasedAt }: Stall): string[] {
  const seconds = (releasedAt - lockedAt) / 1000;
  return seconds < STALL_SECONDS || seconds > STALL_SECONDS + 1 ? [`the table was locked for ${seconds} seconds instead of ${STALL_SECONDS}`] : [];
}

export interface CrashProof {
  exitCode: number | null;
  reason: string | null;
  restarts: number;
  shutdownMessage: boolean;
}

/** Collects the evidence that the app was really killed. `before`: how often its container had restarted already. */
export function crashProof(status: any, before: number, victim: Victim, victimLog: string): CrashProof {
  const ended = [status?.lastState?.terminated, status?.state?.terminated].find(
    (state) => state?.containerID === `containerd://${victim.containerId}`,
  );
  return {
    exitCode: ended?.exitCode ?? null,
    reason: ended?.reason ?? null,
    restarts: (status?.restartCount ?? 0) - before,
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
