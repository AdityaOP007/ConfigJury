// Makes sure temporary namespaces never stay behind.
import { access, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { getJson, kubectl } from "../../scripts/lib.mjs";
import { RUNNER } from "./config.ts";
import type { RunRecord } from "./run.ts";

export const RESULTS = path.join(RUNNER, "results");
export const LABEL = "configjury.dev/managed-by";
export const LABEL_VALUE = "runner";
const PREFIX = "configjury-run-";
const LOCK = path.join(RESULTS, ".lock");

export async function createNamespace(name: string, batch: string): Promise<void> {
  const labels = {
    [LABEL]: LABEL_VALUE, "configjury.dev/batch": batch,
    // Kubernetes itself then refuses privileged pods, host files and the host's network. A second guard after safety.ts.
    "pod-security.kubernetes.io/enforce": "baseline",
  };
  // The label is part of the creation, so an unlabelled leftover is impossible.
  await kubectl(["create", "-f", "-"], {
    input: JSON.stringify({ apiVersion: "v1", kind: "Namespace", metadata: { name, labels } }),
  });
}

/** Deletes one temporary namespace and waits until it is gone. Ctrl+C cannot stop it. */
export async function deleteNamespace(name: string): Promise<void> {
  const args = ["delete", "namespace", name, "--ignore-not-found", "--wait=true", "--timeout=120s"];
  await kubectl(args, { detached: true }).catch(() => kubectl(args, { detached: true }));
}

/** Removes namespaces of a runner that was killed. Only ones with both our label and our name. */
export async function removeLeftovers(): Promise<string[]> {
  const { items } = await getJson(["get", "namespaces", "-l", `${LABEL}=${LABEL_VALUE}`]);
  const names: string[] = items.map((item: any) => item.metadata.name);
  for (const name of names.filter((n) => !n.startsWith(PREFIX))) {
    console.log(`WARNING: ${name} has ConfigJury's label but not its name, so it was left alone.`);
  }
  const ours = names.filter((name) => name.startsWith(PREFIX));
  await Promise.all(
    ours.map(async (name) => {
      console.log(`Removing leftover namespace ${name}`);
      await deleteNamespace(name);
    }),
  );
  return ours;
}

/** Writes a file completely or not at all, so a killed runner leaves no half-written file. */
export async function saveJson(file: string, content: unknown): Promise<void> {
  await writeFile(`${file}.tmp`, `${JSON.stringify(content, null, 2)}\n`);
  await rename(`${file}.tmp`, file);
}

export async function readRuns(): Promise<{ folder: string; record: RunRecord }[]> {
  const runs = [];
  for (const batch of (await readdir(RESULTS, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name).sort()) {
    for (const name of (await readdir(path.join(RESULTS, batch))).sort()) {
      const folder = path.join(RESULTS, batch, name);
      const text = await readFile(path.join(folder, "run.json"), "utf8").catch(() => null);
      if (text) runs.push({ folder, record: JSON.parse(text) as RunRecord });
    }
  }
  return runs;
}

/** A run that still says "running" while no runner is active belongs to a killed runner. */
export async function closeKilledRuns(): Promise<RunRecord[]> {
  const closed = [];
  for (const { folder, record } of await readRuns()) {
    if (record.status !== "running") continue;
    record.status = "failed";
    record.interrupted = true;
    record.reasons.push("the runner was killed before this run finished");
    await saveJson(path.join(folder, "run.json"), record);
    console.log(`Marked ${record.id} as failed: the runner was killed`);
    closed.push(record);
  }
  return closed;
}

const isAlive = (pid: number) => access(`/proc/${pid}`).then(() => pid > 0, () => false);

async function isRunner(pid: number): Promise<boolean> {
  // Process numbers are reused, so also check what the process is.
  const command = await readFile(`/proc/${pid}/cmdline`, "utf8").catch(() => "");
  return command.includes("runner/src/cli.ts");
}

/**
 * Allows only one runner at a time. The lock is a name that Linux gives to one process only, in one
 * step, and takes back when that process ends for any reason. So a dead runner cannot leave it behind.
 * The file only says who has the lock. It is written and removed by the owner of the name.
 */
export async function takeLock(file = LOCK, name = "configjury-runner"): Promise<() => Promise<void>> {
  await mkdir(path.dirname(file), { recursive: true });
  const holder = createServer((socket) => socket.destroy());
  const readPid = async () => Number(await readFile(file, "utf8").catch(() => ""));
  const busy = (pid: number) => new Error(`Another runner is active${pid ? ` (process ${pid})` : ""}. Only one run may happen at a time.`);
  // A name that starts with a zero byte is not a file. It exists only while its owner lives.
  await new Promise<void>((resolve, reject) => holder.once("error", reject).listen(`\0${name}`, resolve)).catch(async (error: NodeJS.ErrnoException) => {
    if (error.code !== "EADDRINUSE") throw error;
    // In the first moment the file is missing, or still names a dead runner. Never name that one.
    for (let i = 0; i < 20 && !(await isAlive(await readPid())); i++) await sleep(25);
    const pid = await readPid();
    throw busy((await isAlive(pid)) ? pid : 0);
  });
  holder.unref(); // The lock alone does not keep the runner alive.
  const release = () => new Promise<void>((resolve) => holder.close(() => resolve()));
  try {
    // A file that is still here belongs to a dead runner, or to a living one of an older version.
    const pid = await readPid();
    if (pid && pid !== process.pid && (await isRunner(pid))) throw busy(pid);
    await writeFile(`${file}.tmp`, String(process.pid));
    await rename(`${file}.tmp`, file);
  } catch (error) {
    await release();
    throw error;
  }
  return async () => {
    await rm(file, { force: true });
    await release();
  };
}
