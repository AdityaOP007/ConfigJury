// Records what is needed to tell whether a run really used each setting.
import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { CLUSTER, CONTEXT, run } from "../../scripts/lib.mjs";
import type { Setting } from "./config.ts";
import { waited, type K6Request } from "./measure.ts";

export type Used = "used" | "not used" | "unknown" | "removed";
export interface Usage {
  used: Used;
  evidence: string;
}

/** Kernel counters of one app container. They only ever go up. */
export interface Counters {
  memoryPeak: number;
  memoryLimitHits: number;
  outOfMemoryKills: number;
  cpuThrottled: number;
  cpuThrottledMs: number;
}

/** Reads the counters of all given containers with one command on the node. */
export async function readCounters(containerIds: string[]): Promise<Map<string, Counters>> {
  const text = await run("docker", ["exec", `${CLUSTER}-control-plane`, "sh", "-c", `
    for id in "$@"; do
      for d in /sys/fs/cgroup/kubelet.slice/kubelet-kubepods.slice/*/*/cri-containerd-$id.scope; do
        [ -d "$d" ] || continue
        echo "$id $(cat "$d/memory.peak") $(awk '/^max /{m=$2} /^oom_kill /{o=$2} END{print m+0, o+0}' "$d/memory.events") $(awk '/^nr_throttled /{n=$2} /^throttled_usec /{u=$2} END{print n+0, u+0}' "$d/cpu.stat")"
      done
    done 2>/dev/null; true`, "sh", ...containerIds]);
  const counters = new Map<string, Counters>();
  for (const line of text.trim().split("\n")) {
    const [id, ...numbers] = line.split(" ");
    const [memoryPeak, memoryLimitHits, outOfMemoryKills, cpuThrottled, usec] = numbers.map(Number);
    // A container that stopped halfway through the reading gives an incomplete line.
    if (!id || numbers.length !== 5 || numbers.some((n) => n === "")) continue;
    counters.set(id, {
      memoryPeak: memoryPeak!, memoryLimitHits: memoryLimitHits!, outOfMemoryKills: outOfMemoryKills!,
      cpuThrottled: cpuThrottled!, cpuThrottledMs: usec! / 1000,
    });
  }
  return counters;
}

/** How busy the whole laptop is, to help explain an odd result. Linux only. */
export async function readLaptop(): Promise<Record<string, number>> {
  const [stat, memory, ...pressure] = await Promise.all(
    ["/proc/stat", "/proc/meminfo", "/proc/pressure/cpu", "/proc/pressure/io", "/proc/pressure/memory"].map((f) => readFile(f, "utf8")),
  );
  const cpu = stat!.split("\n")[0]!.trim().split(/\s+/).slice(1).map(Number);
  const waiting = pressure.map((text) => Number(/some .*total=(\d+)/.exec(text)?.[1]));
  return {
    t: Date.now(),
    cpuTotal: cpu.slice(0, 8).reduce((a, b) => a + b, 0),
    cpuIdle: cpu[3]! + cpu[4]!,
    memoryAvailableKb: Number(/MemAvailable:\s+(\d+)/.exec(memory!)?.[1]),
    // Microseconds in which some program had to wait for the CPU, disk or memory.
    waitCpuUs: waiting[0]!, waitDiskUs: waiting[1]!, waitMemoryUs: waiting[2]!,
  };
}

/** Counts each app copy's database connections once a second, over one database session. */
export function watchConnections(namespace: string, file: string): { text: () => string; stop: () => void } {
  const child = spawn(
    "kubectl",
    ["--context", CONTEXT, "exec", "-i", "-n", namespace, "deployment/sample-app-postgres", "--",
      "psql", "-U", "shop", "-d", "shop", "-At", "-F", " "],
    { stdio: ["pipe", "pipe", "ignore"] },
  );
  let text = "";
  const out = createWriteStream(file);
  child.stdout.setEncoding("utf8").on("data", (chunk) => {
    text += chunk;
    out.write(chunk);
  });
  child.on("error", () => {});
  child.on("close", () => out.end());
  child.stdin.on("error", () => {});
  child.stdin.write(
    "SELECT 'CONNECTIONS', client_addr, count(*) FROM pg_stat_activity WHERE application_name = 'sample-app' GROUP BY client_addr \\watch i=1 c=300\n",
  );
  return { text: () => text, stop: () => child.kill() };
}

export interface PodChange {
  t: number;
  pod: string;
  app: boolean;
  running?: boolean;
  ready?: boolean;
  deleting?: boolean;
  restarts?: number;
  gone?: boolean;
}

export interface Evidence {
  loadStart: number;
  loadEnd: number;
  requests: K6Request[];
  /** Counters just before the load, and the last ones seen for every container. */
  countersBefore: Map<string, Counters>;
  countersLast: Map<string, Counters>;
  /** App containers that ran at some point during the load. */
  containers: string[];
  connections: string;
  timeline: PodChange[];
  events: string;
  copyLost: boolean;
  appLogs: string;
}

// The request types in load.js.
const ORDER_TYPES = ["newOrder", "formOrder"] as const;
const ALL_TYPES = ["products", "newOrder", "readOrder", "home", "orderPage", "formOrder"] as const;

const mb = (bytes: number) => `${Math.round(bytes / 1024 / 1024)} MB`;

function judge(setting: Setting, e: Evidence): Usage {
  const say = (condition: boolean, evidence: string): Usage => ({ used: condition ? "used" : "not used", evidence });
  const unknown = (evidence: string): Usage => ({ used: "unknown", evidence });
  const missing = e.containers.filter((id) => !e.countersLast.has(id)).length;
  const added = (key: keyof Counters) =>
    [...e.countersLast].reduce((sum, [id, last]) => sum + last[key] - (e.countersBefore.get(id)?.[key] ?? 0), 0);

  switch (setting.kind) {
    case "memoryLimit": {
      const peak = Math.max(0, ...[...e.countersLast.values()].map((c) => c.memoryPeak));
      const hits = added("memoryLimitHits") + added("outOfMemoryKills");
      if (hits === 0 && missing > 0) return unknown(`no memory data for ${missing} container(s)`);
      return say(hits > 0, `the limit (${setting.value}) was hit ${hits} times; most memory used by one copy: ${mb(peak)}`);
    }
    case "cpuLimit": {
      const times = added("cpuThrottled");
      if (times === 0 && missing > 0) return unknown(`no CPU data for ${missing} container(s)`);
      return say(times > 0, `the limit (${setting.value}) slowed the app ${times} times during the load, ${Math.round(added("cpuThrottledMs"))} ms in total`);
    }
    case "livenessProbe": {
      const restarts = (e.events.match(/failed liveness probe/g) ?? []).length;
      const failures = (e.events.match(/Liveness probe failed/g) ?? []).length;
      return say(restarts > 0, `it restarted ${restarts} copies; events with a failed liveness check: ${failures}`);
    }
    case "readinessProbe": {
      // A running copy that is not ready is a copy the probe keeps traffic away from.
      const held = new Set(
        e.timeline
          .filter((c) => c.app && c.running && !c.ready && !c.deleting && c.t >= e.loadStart && c.t <= e.loadEnd)
          .map((c) => `${c.pod}#${c.restarts}`),
      ).size;
      return say(held > 0, `during the load it held traffic back from ${held} running ${held === 1 ? "copy" : "copies"}`);
    }
    case "replicas":
      return say(e.copyLost, e.copyLost ? "one copy was lost during the load" : "no copy was lost during the load");
    case "poolSize": {
      const counts = [...e.connections.matchAll(/^CONNECTIONS \S+ (\d+)$/gm)].map((m) => Number(m[1]));
      if (counts.length === 0) return unknown("the database connections could not be counted");
      const most = Math.max(...counts);
      return say(most >= Number(setting.value), `most connections used by one copy: ${most} of ${setting.value}${sameAsDefault(setting)}`);
    }
    case "env": {
      const counts = (types: readonly string[], onlyCorrect: boolean) =>
        types.map((type) => e.requests.filter((r) => r.type === type && (r.ok || !onlyCorrect)).length);
      if (setting.testedWhen === "ordersSent") {
        const sent = counts(ORDER_TYPES, false).reduce((a, b) => a + b);
        return say(sent > 0, `new orders sent during the load: ${sent}`);
      }
      const correct = counts(ALL_TYPES, true);
      return say(correct.every((n) => n > 0), `correct answers: ${ALL_TYPES.map((type, i) => `${type} ${correct[i]}`).join(", ")}`);
    }
    case "requestTimeout": {
      const limit = Number(setting.value);
      const reached = e.requests.filter((r) => r.duration >= limit || (r.status === 503 && /took too long/.test(r.error ?? ""))).length;
      const logged = (e.appLogs.match(/RequestTimeoutError/g) ?? []).length;
      const slowest = Math.max(0, ...e.requests.map(waited));
      return say(reached + logged > 0, `requests that reached ${limit} ms: ${reached}; slowest: ${Math.round(slowest)} ms${sameAsDefault(setting)}`);
    }
  }
}

function sameAsDefault(setting: Setting): string {
  return Number(setting.value) === setting.appDefault
    ? ". The app's own default is the same value, so removing the setting changes nothing"
    : "";
}

export function judgeAll(settings: Setting[], removed: Setting | null, evidence: Evidence): Record<string, Usage> {
  return Object.fromEntries(
    settings.map((s) => [s.name, s.name === removed?.name ? { used: "removed", evidence: "removed in this run" } : judge(s, evidence)]),
  );
}

export interface Situation {
  /** Null means it could not be measured. */
  happened: boolean | null;
  evidence: string;
}

// Without the setting itself, nothing shows whether its situation happened.
const ONLY_WITH_SETTING: Setting["kind"][] = ["memoryLimit", "cpuLimit", "livenessProbe", "readinessProbe"];

/** Did the situation happen in which each setting should matter? Also answered when the setting is removed. */
export function situations(settings: Setting[], removed: Setting | null, evidence: Evidence): Record<string, Situation> {
  return Object.fromEntries(settings.map((s): [string, Situation] => {
    if (s.name === removed?.name && ONLY_WITH_SETTING.includes(s.kind)) {
      return [s.name, { happened: null, evidence: "cannot be measured without the setting" }];
    }
    const { used, evidence: text } = judge(s, evidence);
    return [s.name, { happened: used === "unknown" ? null : used === "used", evidence: text }];
  }));
}
