// What the worker needs to know about this computer. The tests use a pretend one.
import { execFile } from "node:child_process";
import { readdir, readFile, statfs } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { RESULTS, LABEL, LABEL_VALUE } from "../../runner/src/cleanup.ts";
import { CLUSTER, CONTEXT } from "../../scripts/lib.mjs";
import { ROOT } from "./files.ts";
import type { ProblemCode } from "./types.ts";

export interface Machine {
  /** The runner's command, without a shell. */
  runner: string[];
  results: string;
  /** The real runner starts only projects that passed their check. */
  needsCheck: boolean;
  /** What stops a test from starting, or null. */
  problem: () => Promise<ProblemCode | null>;
  onBattery: () => Promise<boolean>;
  /** Runners that are working now, whoever started them. */
  runners: () => Promise<number[]>;
  /** The process that holds the runner's lock, or null. */
  lockedBy: () => Promise<number | null>;
  /** Temporary namespaces that still exist. Fails if the cluster does not answer. */
  leftovers: () => Promise<string[]>;
}

const run = async (command: string, args: string[]) => (await promisify(execFile)(command, args, { timeout: 15_000 })).stdout;
const works = (command: string, args: string[]) => run(command, args).then(() => true, () => false);
const numberIn = async (file: string) => Number(await readFile(file, "utf8"));

// The limits that "pnpm run setup" recommends for several kind clusters on one computer.
export const INOTIFY = { instances: 512, watches: 524_288 };
export const MIN_FREE_GB = 5;

/** Is this process a runner that works, and not one that only prints something? */
export function isWorkingRunner(args: string[]): boolean {
  if (path.basename(args[0] ?? "") !== "node") return false;
  if (args.some((a) => a.endsWith("runner/src/app-cli.ts")) && args.includes("check")) return true; // It uses the cluster too.
  const at = args.findIndex((a) => a.endsWith("runner/src/cli.ts"));
  if (at === -1) return false;
  const rest = args.slice(at + 1);
  return !rest.includes("--dry-run") && !rest.includes("--help") && !["report", "import"].includes(rest[0] ?? "");
}

export const thisComputer: Machine = {
  runner: [process.execPath, path.join(ROOT, "runner/src/cli.ts")],
  results: RESULTS,
  needsCheck: true,
  async problem() {
    const state = (await run("docker", ["inspect", "-f", "{{.State.Running}}", `${CLUSTER}-control-plane`]).catch(() => "missing")).trim();
    if (state === "missing") return (await works("docker", ["version"])) ? "cluster_missing" : "docker_off";
    if (state !== "true") return "cluster_off";
    const ready = await run("kubectl", ["--context", CONTEXT, "get", "nodes", "-o", "jsonpath={.items[*].status.conditions[?(@.type=='Ready')].status}"]).catch(() => "");
    if (ready.trim() !== "True") return "cluster_not_ready";
    const [instances, watches] = await Promise.all(["instances", "watches"].map((n) => numberIn(`/proc/sys/fs/inotify/max_user_${n}`)));
    if (instances! < INOTIFY.instances || watches! < INOTIFY.watches) return "inotify_low";
    const places = ["/", ROOT, (await run("docker", ["info", "-f", "{{.DockerRootDir}}"]).catch(() => "/")).trim()];
    for (const place of places) {
      const disk = await statfs(place).catch(() => null); // Docker's folder may be private. "/" is checked anyway.
      if (disk && (disk.bavail * disk.bsize) / 1e9 < MIN_FREE_GB) return "disk_full";
    }
    return null;
  },
  async onBattery() {
    const folder = "/sys/class/power_supply";
    const mains = [];
    for (const name of await readdir(folder).catch(() => [])) {
      if ((await readFile(path.join(folder, name, "type"), "utf8").catch(() => "")).trim() === "Mains") mains.push(await numberIn(path.join(folder, name, "online")).catch(() => 1));
    }
    return mains.length > 0 && mains.every((online) => online === 0);
  },
  async runners() {
    const found = [];
    for (const pid of (await readdir("/proc")).filter((n) => /^\d+$/.test(n))) {
      const args = (await readFile(`/proc/${pid}/cmdline`, "utf8").catch(() => "")).split("\0");
      if (isWorkingRunner(args)) found.push(Number(pid));
    }
    return found;
  },
  lockedBy: async () => Number(await readFile(path.join(RESULTS, ".lock"), "utf8").catch(() => "")) || null,
  leftovers: async () => (await run("kubectl", ["--context", CONTEXT, "get", "namespaces", "-l", `${LABEL}=${LABEL_VALUE}`, "-o", "jsonpath={.items[*].metadata.name}"])).split(/\s+/).filter(Boolean),
};
