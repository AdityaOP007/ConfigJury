// A pretend world for the tests: a throwaway database, and a folder that plays the cluster.
// The queue, the worker and the API are the real ones. Only the runner and the computer are pretend.
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { RESULTS_DB } from "../../../scripts/lib.mjs";
import type { Machine } from "../../src/machine.ts";

const HERE = import.meta.dirname;
export const RUNNER = path.join(HERE, "runner.ts");
const docker = (args: string[], input?: string) => execFileSync("docker", args, { encoding: "utf8", input, stdio: ["pipe", "pipe", "pipe"], maxBuffer: 1e8 });

/** Its chart is in this repository, so the tests download nothing. */
export const OTHER = "forgeflow-items";

export interface World { folder: string; port: number; container: string; env: Record<string, string> }

/** Call this before importing anything that connects to the database: it sets where that is. */
export async function makeWorld(folder: string, port: number): Promise<World> {
  const container = `configjury-test-db-${port}`;
  rmSync(folder, { recursive: true, force: true });
  for (const part of ["results", "namespaces", "logs"]) mkdirSync(path.join(folder, part), { recursive: true });
  try { docker(["rm", "-f", "-v", container]); } catch { /* there was none */ }
  const password = randomBytes(12).toString("hex");
  docker(["run", "-d", "--name", container, "--label", "configjury.dev/managed-by=test", "-e", "POSTGRES_USER=configjury", "-e", `POSTGRES_PASSWORD=${password}`,
    "-p", `127.0.0.1:${port}:5432`, "postgres:16.9-alpine3.20"]);
  // The image starts PostgreSQL twice. Only the second one listens on the network.
  for (let i = 0; ; i++) {
    try { docker(["exec", container, "pg_isready", "-h", "127.0.0.1", "-U", "configjury"]); break; } catch { if (i > 120) throw new Error("the test database did not start"); await sleep(250); }
  }
  // A copy of the real results database, read by pg_dump. Tests from the website are left out of it.
  const copy = docker(["exec", RESULTS_DB, "pg_dump", "-U", "configjury", "--schema=public", "--no-privileges", "configjury"]).replace(/^CREATE SCHEMA public;$/m, "").replace(/^\\(un)?restrict.*$/gm, "");
  docker(["exec", "-i", container, "psql", "-q", "-v", "ON_ERROR_STOP=1", "-U", "configjury"], `${copy}\nDELETE FROM public.runs WHERE batch_id ~ '^(web|hand)-'; DELETE FROM public.batches WHERE id ~ '^(web|hand)-';`);
  const env = { RESULTS_DB_PORT: String(port), API_ENV_FILE: path.join(folder, "api.env"), OWNER_FILE: path.join(folder, "owner.env"), CONFIGJURY_ACTIONS: path.join(folder, "actions.log"), CONFIGJURY_CHECKS: path.join(folder, "checks"), CONFIGJURY_RESULTS: path.join(folder, "results") };
  writeFileSync(env.OWNER_FILE, `POSTGRES_PASSWORD=${password}\n`);
  Object.assign(process.env, env);
  const { ensureUsers } = await import("../../src/users.ts");
  await ensureUsers(port, env.OWNER_FILE);
  // Two projects count as checked, so that the website can offer its tests.
  const [{ checksumFor, sourcesOf }, { loadProject }] = await Promise.all([import("../../../runner/src/check.ts"), import("../../../runner/src/project.ts")]);
    mkdirSync(env.CONFIGJURY_CHECKS, { recursive: true });
  for (const name of [OTHER, "sample-shop"]) {
    const project = await loadProject(name);
    const checked = { project: name, passedAt: "2026-12-26T12:00:00.000Z", checksum: await checksumFor(project, "pretend"), imageTag: "pretend", readyMs: 3000, extraSeconds: name === OTHER ? 30 : 21, internet: "pretend", sources: await sourcesOf(project) };
    writeFileSync(path.join(env.CONFIGJURY_CHECKS, `${name}.json`), JSON.stringify(checked));
  }
  return { folder, port, container, env };
}
export const endWorld = (w: World) => {
  docker(["rm", "-f", "-v", w.container]);
  rmSync(w.folder, { recursive: true, force: true });
};
export const database = (w: World, action: "stop" | "start") => void docker(action === "stop" ? ["stop", "-t", "2", w.container] : ["start", w.container]);

/** Changes the pretend computer: a problem such as "cluster_off", the speed of a step, and so on. */
export const set = (folder: string, name: "problem" | "speed" | "battery" | "fail" | "worse" | "github", value: string | null) =>
  value === null ? rmSync(path.join(folder, name), { force: true }) : writeFileSync(path.join(folder, name), value);
export const read = (folder: string, name: string): string | null => {
  try { return readFileSync(path.join(folder, name), "utf8"); } catch { return null; }
};

export function pretendRunners(folder: string): number[] {
  return readdirSync("/proc").filter((n) => /^\d+$/.test(n)).filter((pid) => {
    const args = (() => { try { return readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0"); } catch { return []; } })();
    return args[1] === RUNNER && args[2] === folder;
  }).map(Number);
}
export const pretendMachine = (folder: string): Machine => ({
  runner: [process.execPath, RUNNER, folder],
  results: path.join(folder, "results"),
  needsCheck: false, // Nothing real is started, so nothing must be checked first.
  problem: async () => read(folder, "problem") as never,
  onBattery: async () => existsSync(path.join(folder, "battery")),
  runners: async () => pretendRunners(folder),
  lockedBy: async () => Number(read(folder, "results/.lock")) || null,
  leftovers: async () => {
    if (read(folder, "problem") === "cluster_off") throw new Error("the cluster does not answer");
    return readdirSync(path.join(folder, "namespaces"));
  },
});

export function startWorker(w: World): ChildProcess {
  return spawn(process.execPath, [path.join(HERE, "worker.ts"), w.folder], { env: { ...process.env, ...w.env }, stdio: ["ignore", process.env.SHOW_WORKER ? "inherit" : "ignore", "inherit"], detached: true });
}
