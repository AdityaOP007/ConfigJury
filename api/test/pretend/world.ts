// A pretend world for the tests: a throwaway database, and a folder that plays the cluster.
// The queue, the worker and the API are the real ones. Only the runner and the computer are pretend.
import { execFile, execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { RESULTS_DB } from "../../../scripts/lib.mjs";
import type { Machine } from "../../src/machine.ts";

const HERE = import.meta.dirname;
export const RUNNER = path.join(HERE, "runner.ts");
const docker = (args: string[], input?: string) => execFileSync("docker", args, { encoding: "utf8", input, stdio: ["pipe", "pipe", "pipe"], maxBuffer: 1e8 });
const dockerLater = promisify(execFile);

/** Its chart is in this repository, so the tests download nothing. */
export const OTHER = "forgeflow-items";

export interface World { folder: string; port: number; container: string; env: Record<string, string> }

/** Call this before importing anything that connects to the database: it sets where that is. */
export async function makeWorld(folder: string, port: number): Promise<World> {
  const container = `configjury-test-db-${port}`;
  try {
    return await fillWorld(folder, port, container);
  } catch (error) {
    try { docker(["rm", "-f", "-v", container]); } catch { /* the first error matters more */ }
    throw error;
  }
}
async function fillWorld(folder: string, port: number, container: string): Promise<World> {
  rmSync(folder, { recursive: true, force: true });
  for (const part of ["results", "namespaces", "logs"]) mkdirSync(path.join(folder, part), { recursive: true });
  try { docker(["rm", "-f", "-v", container]); } catch { /* there was none */ }
  const password = randomBytes(12).toString("hex");
  docker(["run", "-d", "--name", container, "--label", "configjury.dev/managed-by=test", "-e", "POSTGRES_USER=configjury", "-e", `POSTGRES_PASSWORD=${password}`,
    "-p", `127.0.0.1:${port}:5432`, "postgres:16.9-alpine3.20"]);
  await databaseReady(container);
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
/** Waits until PostgreSQL itself says that it accepts connections. */
async function databaseReady(container: string): Promise<void> {
  // The image starts PostgreSQL twice. Only the second one listens on the network.
  for (let i = 0; ; i++) {
    try { await dockerLater("docker", ["exec", container, "pg_isready", "-h", "127.0.0.1", "-U", "configjury"]); return; } catch { if (i > 120) throw new Error("the test database did not start"); await sleep(250); }
  }
}
/**
 * Switches the test database off, or on until it is ready. It must not block: the API runs in the same process.
 * On a busy computer, a blocking "docker stop" froze it for so long that the next request found a dead connection.
 */
export async function database(w: World, action: "stop" | "start"): Promise<void> {
  await dockerLater("docker", action === "stop" ? ["stop", "-t", "2", w.container] : ["start", w.container]);
  if (action === "start") await databaseReady(w.container);
}

/** Changes the pretend computer: a problem such as "cluster_off", the speed of a step, and so on. */
export const set = (folder: string, name: "problem" | "speed" | "battery" | "fail" | "worse" | "github" | "hold" | "noisy", value: string | null) =>
  value === null ? rmSync(path.join(folder, name), { force: true }) : writeFileSync(path.join(folder, name), value);
export const read = (folder: string, name: string): string | null => {
  try { return readFileSync(path.join(folder, name), "utf8"); } catch { return null; }
};

/**
 * Keeps the pretend runner in its next load step, and returns when it says that it is there. What the API
 * shows is always a little old: on a busy computer the runner was already two steps further.
 */
export async function holdInLoad(folder: string, ms = 15_000): Promise<void> {
  rmSync(path.join(folder, "held"), { force: true });
  set(folder, "hold", "yes");
  for (const end = Date.now() + ms; read(folder, "held") === null; await sleep(10)) if (Date.now() > end) throw new Error("the pretend runner never came to its load step");
}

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
  return spawn(process.execPath, [path.join(HERE, "worker.ts"), w.folder], { env: { ...process.env, ...w.env }, stdio: ["pipe", process.env.SHOW_WORKER ? "inherit" : "ignore", "inherit"], detached: true });
}
