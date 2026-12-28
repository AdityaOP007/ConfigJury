// What every experiment needs: a lock, cleanup, the internet block, the images and the database.
import { readFile } from "node:fs/promises";
import type pg from "pg";
import { parse } from "yaml";
import { ensureInDocker, loadImage } from "../../scripts/lib.mjs";
import { stayAwake } from "./awake.ts";
import { closeKilledRuns, removeLeftovers, takeLock } from "./cleanup.ts";
import { openDatabase, storeRuns } from "./database.ts";
import { loadSeconds, type Failure, type Timing } from "./failures.ts";
import { closeFirewall, openFirewall } from "./network.ts";
import { SHOP } from "./project.ts";
import { QUIET_SECONDS } from "./quiet.ts";
import { LOAD_JOB, type RunRecord } from "./run.ts";

// Measured in Phase 3A with the sample shop: what a run needs besides its load. For other apps, the
// check measures it. A copy that stays frozen also uses its whole grace period when its namespace is deleted.
const EXTRA_SECONDS = 22;
type Planned = { failure: Failure; setting: string | null }[];
export type Estimated = Timing & { extraSeconds?: number; settings: { name: string; kind: string }[] };
export const estimateSeconds = (runs: Planned, app: Estimated): number =>
  runs.reduce((sum, r) => sum + loadSeconds(r.failure, app) + (app.extraSeconds ?? EXTRA_SECONDS)
    + (r.failure === "freeze" && app.settings.find((s) => s.name === r.setting)?.kind === "livenessProbe" ? app.graceSeconds : 0), 0);
/** Rules version 4: every full round waits at least these seconds for a quiet disk, and a noisy round is done twice. */
export const waitSeconds = (rounds: number) => rounds * QUIET_SECONDS;
export const estimate = (runs: Planned, app: Estimated) => `${runs.length} runs, about ${Math.ceil(estimateSeconds(runs, app) / 60)} minutes`;

export async function withDatabase(project: string, work: (pool: pg.Pool) => Promise<void>): Promise<boolean> {
  let pool: pg.Pool | undefined;
  try {
    pool = await openDatabase(project);
    await work(pool);
    return true;
  } catch (error) {
    console.log(`WARNING: not stored in the results database: ${(error as Error).message}`);
    console.log("The raw files are safe. Later, run: pnpm run experiment import");
    return false;
  } finally {
    await pool?.end().catch(() => {});
  }
}

export async function recover(): Promise<void> {
  await openFirewall();
  const removed = await removeLeftovers();
  const closed = await closeKilledRuns();
  for (const project of new Set(closed.map((r) => r.project ?? SHOP))) await withDatabase(project, (pool) => storeRuns(pool, closed.filter((r) => (r.project ?? SHOP) === project)));
  if (removed.length + closed.length === 0) console.log("No leftovers found.");
}

export interface Session { signal: AbortSignal; loadImage: string }

export const CHANGED = "The runner, rules, load test, chart, config or an image changed since this batch started";

/**
 * Works with a lock, a cleanup, a stop signal, no internet for the copies, and an awake laptop.
 * With `watched`, the website's worker started it: when the worker dies, it stops like after Ctrl+C.
 */
export async function withSession(work: (session: Session) => Promise<void>, { watched = false, database = null as string | null } = {}): Promise<void> {
  const releaseLock = await takeLock();
  const stop = new AbortController();
  const halt = (what: string, reason: string) => {
    console.log(stop.signal.aborted ? "\nStill cleaning up, please wait..." : `\n${what}. Cleaning up, please wait...`);
    stop.abort(new Error(reason));
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => halt(`${signal} received`, `stopped by ${signal}`));
  }
  // The worker holds the other end of the standard input. It closes when the worker ends, for any reason.
  if (watched) process.stdin.on("error", () => {}).on("close", () => halt("The worker is gone", "stopped because the worker is gone")).resume();
  let allowSleep = () => {};
  try {
    allowSleep = await stayAwake();
    await recover();
    const k6: string = parse(await readFile(LOAD_JOB, "utf8")).spec.template.spec.containers[0].image;
    await ensureInDocker(k6, "k6", "experiments/phase-1/job.yaml");
    await loadImage(k6);
    await closeFirewall();
    if (database) await withDatabase(database, async () => {}); // Start it now, so its start does not disturb a run.
    await work({ signal: stop.signal, loadImage: k6 });
  } finally {
    if (watched) process.stdin.removeAllListeners("close").destroy();
    await openFirewall().catch((error) => console.log(`WARNING: the cluster's pods still have no internet: ${error.message}\nTo open it: pnpm run experiment cleanup`));
    allowSleep();
    await releaseLock();
  }
}

export function printResult(record: RunRecord): void {
  const m = record.metrics;
  const numbers = m ? `: ${m.requests} requests, ${m.failed} failed, ${m.slow} slow, p95 ${m.p95?.toFixed(1)} ms, max ${m.max?.toFixed(0)} ms` : "";
  const marks = [...(record.timingSensitive ? ["timing-sensitive"] : []), ...((record.noisy ?? []).length > 0 ? ["noisy"] : [])];
  console.log(`  ${record.status.toUpperCase()}${marks.length ? ` (${marks.join(", ")})` : ""}${numbers}`);
  [...record.reasons, ...(record.noisy ?? [])].forEach((reason) => console.log(`  reason: ${reason}`));
}
