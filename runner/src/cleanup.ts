// Makes sure temporary namespaces never stay behind.
import { mkdir, open, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { getJson, kubectl } from "../../scripts/lib.mjs";
import { RUNNER } from "./config.ts";
import type { RunRecord } from "./run.ts";

export const RESULTS = path.join(RUNNER, "results");
export const LABEL = "configjury.dev/managed-by";
export const LABEL_VALUE = "runner";
const PREFIX = "configjury-run-";
const LOCK = path.join(RESULTS, ".lock");

export async function createNamespace(name: string, batch: string): Promise<void> {
  const labels = { [LABEL]: LABEL_VALUE, "configjury.dev/batch": batch };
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

async function isRunner(pid: number): Promise<boolean> {
  // Process numbers are reused, so also check what the process is.
  const command = await readFile(`/proc/${pid}/cmdline`, "utf8").catch(() => "");
  return command.includes("runner/src/cli.ts");
}

/** Allows only one runner at a time. A lock left by a killed runner is replaced. */
export async function takeLock(): Promise<() => Promise<void>> {
  await mkdir(RESULTS, { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const file = await open(LOCK, "wx");
      await file.writeFile(String(process.pid));
      await file.close();
      return () => rm(LOCK, { force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const pid = Number(await readFile(LOCK, "utf8").catch(() => ""));
      if (pid && (await isRunner(pid))) throw new Error(`Another runner is active (process ${pid}). Only one run may happen at a time.`);
      await rm(LOCK, { force: true });
    }
  }
  throw new Error("Could not take the runner's lock. Is another runner starting?");
}
