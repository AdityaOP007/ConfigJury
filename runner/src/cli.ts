// The command line. Start it with: pnpm run experiment
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import type pg from "pg";
import { parse } from "yaml";
import { CHART, NAMESPACE, ensureInDocker, getJson, loadImage, main, requireCluster } from "../../scripts/lib.mjs";
import { proveRemovals } from "./chart.ts";
import { RESULTS, closeKilledRuns, readRuns, removeLeftovers, saveJson, takeLock } from "./cleanup.ts";
import { loadSettings, type Setting } from "./config.ts";
import { openDatabase, storeRuns } from "./database.ts";
import { FAILURES, type Failure } from "./failures.ts";
import { fingerprint } from "./inputs.ts";
import { report } from "./report.ts";
import { LOAD_FOLDER, doRun, type RunRecord } from "./run.ts";

const USAGE = `Usage: pnpm run experiment [command] [options]
  (no command)          test the settings, one run at a time
  cleanup               remove leftovers of a killed runner
  import                load all raw results into the results database again
  report [batch]        print a batch as tables (default: the newest)
Options:
  --setting <name>      test only this setting, plus the normal copy
  --failure <type>      only this failure: ${FAILURES.join(", ")}
  --dry-run             show the plan and the estimated time, change nothing`;
// Measured in Phase 1, from the start of one run to the start of the next.
const SECONDS_PER_RUN = 115;

async function withDatabase(work: (pool: pg.Pool) => Promise<void>): Promise<boolean> {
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

async function recover(): Promise<void> {
  const removed = await removeLeftovers();
  const closed = await closeKilledRuns();
  if (closed.length > 0) await withDatabase((pool) => storeRuns(pool, closed));
  if (removed.length + closed.length === 0) console.log("No leftovers found.");
}

async function experiment(only: { setting?: string; failure?: string }, dryRun: boolean): Promise<void> {
  const settings = await loadSettings();
  if (only.setting && !settings.some((s) => s.name === only.setting)) {
    throw new Error(`Unknown setting "${only.setting}". Use one of: ${settings.map((s) => s.name).join(", ")}`);
  }
  if (only.failure && !FAILURES.includes(only.failure as Failure)) {
    throw new Error(`Unknown failure "${only.failure}". Use one of: ${FAILURES.join(", ")}`);
  }
  const chosen = settings.filter((s) => !only.setting || s.name === only.setting);
  const plan = FAILURES.filter((f) => !only.failure || f === only.failure).flatMap((failure) =>
    [null, ...chosen].map((setting: Setting | null) => ({ failure, setting })),
  );

  await requireCluster();
  // Test the image that is deployed now. This only reads that deployment.
  const deployed = await getJson(["get", "deployment", "sample-app", "-n", NAMESPACE]).catch(() => {
    throw new Error("The sample app is not deployed. Run: pnpm run deploy");
  });
  const imageTag: string = deployed.spec.template.spec.containers[0].image.split(":").pop();
  const normalFields = await proveRemovals(imageTag, settings);
  console.log(`Config check: ${settings.length} settings match the chart, and removing each one changes nothing else.`);

  const estimate = `${plan.length} runs, about ${Math.ceil((plan.length * SECONDS_PER_RUN) / 60)} minutes`;
  console.log(`Plan: ${estimate}, image ${imageTag}`);
  plan.forEach(({ failure, setting }, i) =>
    console.log(`  ${String(i + 1).padStart(2)}. failure: ${failure.padEnd(6)}  removed: ${setting ? `${setting.name} (${setting.path})` : "nothing (normal)"}`),
  );
  if (dryRun) {
    console.log("Dry run: nothing was changed.");
    return;
  }

  const releaseLock = await takeLock();
  const stop = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => {
      console.log(stop.signal.aborted ? "\nStill cleaning up, please wait..." : `\n${signal} received. Cleaning up, please wait...`);
      stop.abort(new Error(`stopped by ${signal}`));
    });
  }
  try {
    await recover();
    const k6Image = parse(await readFile(path.join(LOAD_FOLDER, "job.yaml"), "utf8")).spec.template.spec.containers[0].image;
    await ensureInDocker(k6Image, "k6", "experiments/phase-1/job.yaml");
    await loadImage(k6Image);
    await withDatabase(async () => {}); // Start it now, so its start does not disturb a run.

    const batch = new Date().toISOString().slice(0, 19).replaceAll(/[-:]/g, "");
    const batchFolder = path.join(RESULTS, batch);
    await mkdir(batchFolder);
    const postgres = parse(await readFile(path.join(CHART, "values.yaml"), "utf8")).database.image;
    const inputs = await fingerprint(imageTag, [k6Image, postgres]);
    await saveJson(path.join(batchFolder, "inputs.json"), inputs);
    console.log(`Checksum of runner, load test, chart, config and images: ${inputs.checksum}`);
    const records: RunRecord[] = [];
    const started = Date.now();
    for (const [i, { failure, setting }] of plan.entries()) {
      if (stop.signal.aborted) break;
      console.log(`\nTest ${i + 1} of ${plan.length}: failure ${failure}, removed ${setting?.name ?? "nothing (normal)"}`);
      // A run that is not valid is kept, explained and repeated once. A surprising result is valid.
      for (const repeat of [false, true]) {
        if ((await fingerprint(imageTag, [k6Image, postgres])).checksum !== inputs.checksum) {
          throw new Error("The runner, load test, chart, config or an image changed during the experiment, so it was stopped.");
        }
        if (repeat) console.log("  Repeating this run once");
        const record = await doRun(
          { batch, position: i + 1, setting, failure, settings, normalFields, imageTag, inputs: inputs.checksum, repeat },
          batchFolder, stop.signal,
        );
        records.push(record);
        const m = record.metrics;
        const numbers = m ? `: ${m.requests} requests, ${m.failed} failed, ${m.slow} slow, p95 ${m.p95?.toFixed(1)} ms, max ${m.max?.toFixed(0)} ms` : "";
        console.log(`  ${record.status.toUpperCase()}${record.timingSensitive ? " (timing-sensitive)" : ""}${numbers}`);
        record.reasons.forEach((reason) => console.log(`  reason: ${reason}`));
        await withDatabase((pool) => storeRuns(pool, [record]));
        if (record.status === "valid" || stop.signal.aborted) break;
      }
    }
    console.log(`\n${report(records)}\n`);
    const count = (status: string) => records.filter((r) => r.status === status).length;
    console.log(`Finished ${records.length} runs for ${plan.length} planned tests in ${Math.round((Date.now() - started) / 60_000)} minutes: ${count("valid")} valid, ${count("invalid")} invalid, ${count("failed")} failed.`);
    console.log(`Raw results: ${path.relative(process.cwd(), batchFolder)}`);
    if (stop.signal.aborted) process.exitCode = 130;
    else if (count("valid") < plan.length) process.exitCode = 1;
  } finally {
    await releaseLock();
  }
}

await main(async () => {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      setting: { type: "string" }, failure: { type: "string" },
      "dry-run": { type: "boolean", default: false }, help: { type: "boolean", default: false },
    },
  });
  const [command, argument] = positionals;
  if (values.help) console.log(USAGE);
  else if (command === undefined) await experiment(values, values["dry-run"]);
  else if (command === "cleanup") {
    await requireCluster();
    const releaseLock = await takeLock();
    await recover().finally(releaseLock);
  } else if (command === "import") {
    const records = (await readRuns()).map(({ record }) => record).filter((r) => r.status !== "running");
    if (await withDatabase((pool) => storeRuns(pool, records))) console.log(`Imported ${records.length} runs.`);
    else process.exitCode = 1;
  } else if (command === "report") {
    const records = (await readRuns()).map(({ record }) => record);
    const batch = argument ?? records.at(-1)?.batch;
    const chosen = records.filter((r) => r.batch === batch);
    if (chosen.length === 0) throw new Error("There are no results for that batch.");
    console.log(report(chosen));
  } else throw new Error(`Unknown command "${command}"\n${USAGE}`);
});
