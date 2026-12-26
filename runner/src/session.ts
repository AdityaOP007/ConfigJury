// What every experiment needs: the deployed image, a lock, cleanup and the database.
import { readFile } from "node:fs/promises";
import path from "node:path";
import type pg from "pg";
import { parse } from "yaml";
import { CHART, NAMESPACE, ensureInDocker, getJson, loadImage, requireCluster } from "../../scripts/lib.mjs";
import { stayAwake } from "./awake.ts";
import { proveRemovals } from "./chart.ts";
import { closeKilledRuns, removeLeftovers, takeLock } from "./cleanup.ts";
import type { Setting } from "./config.ts";
import { openDatabase, storeRuns } from "./database.ts";
import { GRACE_SECONDS, loadSeconds, type Failure } from "./failures.ts";
import { fingerprint, type Inputs } from "./inputs.ts";
import { LOAD_JOB, type RunRecord } from "./run.ts";

// Measured in Phase 3A: what a run needs besides its load. A copy that stays frozen also
// uses its whole grace period when its namespace is deleted.
const EXTRA_SECONDS = 22;
type Planned = { failure: Failure; setting: string | null }[];
export const estimateSeconds = (runs: Planned, settings: Setting[]): number =>
  runs.reduce((sum, r) => sum + loadSeconds(r.failure, settings) + EXTRA_SECONDS + (r.failure === "freeze" && r.setting === "liveness-probe" ? GRACE_SECONDS : 0), 0);
export const estimate = (runs: Planned, settings: Setting[]) => `${runs.length} runs, about ${Math.ceil(estimateSeconds(runs, settings) / 60)} minutes`;

export async function withDatabase(work: (pool: pg.Pool) => Promise<void>): Promise<boolean> {
  let pool: pg.Pool | undefined;
  try {
    pool = await openDatabase();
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
  const removed = await removeLeftovers();
  const closed = await closeKilledRuns();
  if (closed.length > 0) await withDatabase((pool) => storeRuns(pool, closed));
  if (removed.length + closed.length === 0) console.log("No leftovers found.");
}

/** Finds the deployed image and proves that each setting can be removed. Changes nothing. */
export async function prepare(settings: Setting[]): Promise<{ imageTag: string; normalFields: Map<string, unknown> }> {
  await requireCluster();
  // Test the image that is deployed now. This only reads that deployment.
  const deployed = await getJson(["get", "deployment", "sample-app", "-n", NAMESPACE]).catch(() => {
    throw new Error("The sample app is not deployed. Run: pnpm run deploy");
  });
  const imageTag: string = deployed.spec.template.spec.containers[0].image.split(":").pop();
  const normalFields = await proveRemovals(imageTag, settings);
  console.log(`Config check: ${settings.length} settings match the chart, and removing each one changes nothing else.`);
  return { imageTag, normalFields };
}

export interface Session {
  signal: AbortSignal;
  /** The checksum of everything that could change a result, as it is now. */
  readInputs: () => Promise<Inputs>;
}

export const CHANGED = "The runner, rules, load test, chart, config or an image changed since this batch started";

/**
 * Runs an experiment with a lock, a cleanup, a stop signal, the images and an awake laptop.
 * With `watched`, the website's worker started it: when the worker dies, it stops like after Ctrl+C.
 */
export async function withSession(imageTag: string, work: (session: Session) => Promise<void>, watched = false): Promise<void> {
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
    const k6 = parse(await readFile(LOAD_JOB, "utf8")).spec.template.spec.containers[0].image;
    await ensureInDocker(k6, "k6", "experiments/phase-1/job.yaml");
    await loadImage(k6);
    await withDatabase(async () => {}); // Start it now, so its start does not disturb a run.
    const postgres = parse(await readFile(path.join(CHART, "values.yaml"), "utf8")).database.image;
    await work({ signal: stop.signal, readInputs: () => fingerprint(imageTag, [k6, postgres]) });
  } finally {
    if (watched) process.stdin.removeAllListeners("close").destroy();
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
