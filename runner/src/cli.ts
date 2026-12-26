// The command line. Start it with: pnpm run experiment
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { main, requireCluster } from "../../scripts/lib.mjs";
import { concludeBatch, readPlan, rejudge, verdictExperiment } from "./batch.ts";
import { RESULTS, readRuns, saveJson, takeLock } from "./cleanup.ts";
import { loadSettings, type Setting } from "./config.ts";
import { storePlan, storeRuns } from "./database.ts";
import { FAILURES, type Failure } from "./failures.ts";
import { report } from "./report.ts";
import { doRun, type RunRecord } from "./run.ts";
import { CHANGED, estimate, prepare, printResult, recover, withDatabase, withSession } from "./session.ts";

const USAGE = `Usage: pnpm run experiment [command] [options]
  judge                 the verdict experiment: 10 rounds of each failure, then verdicts
  judge <batch>         judge a finished batch again from its raw files
  (no command)          one run per setting and failure, differences only
  cleanup               remove leftovers of a killed runner
  import                load all raw results into the results database again
  report [batch]        print a batch without verdicts as tables (default: the newest)
Options for judge:
  --experiment <name>   an experiment from settings.yaml (default: phase-3b)
  --rules <version>     with <batch>: judge it by other rules, print only, save nothing
  --practice            2 rounds of each failure, stored apart, never used for a verdict
  --seed <text>         use this seed for the random order
  --resume <batch>      continue an interrupted batch
Options for judge that the website uses, for one setting in one failure:
  --setting, --failure, --rounds <1 or 10>, --batch <web-...>
  --watched             report the progress in a file, and stop when the standard input closes
Options without a command:
  --setting <name>      test only this setting, plus the normal copy
  --failure <type>      only this failure: ${FAILURES.join(", ")}
For both:
  --dry-run             show the plan and the estimated time, change nothing`;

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
  const { imageTag, normalFields } = await prepare(settings);
  console.log(`Plan: ${estimate(plan.map((p) => ({ failure: p.failure, setting: p.setting?.name ?? null })), settings)}, image ${imageTag}`);
  plan.forEach(({ failure, setting }, i) =>
    console.log(`  ${String(i + 1).padStart(2)}. failure: ${failure.padEnd(6)}  removed: ${setting ? `${setting.name} (${setting.path})` : "nothing (normal)"}`),
  );
  if (dryRun) {
    console.log("Dry run: nothing was changed.");
    return;
  }

  await withSession(imageTag, async ({ signal, readInputs }) => {
    const batch = new Date().toISOString().slice(0, 19).replaceAll(/[-:]/g, "");
    const batchFolder = path.join(RESULTS, batch);
    await mkdir(batchFolder);
    const inputs = await readInputs();
    await saveJson(path.join(batchFolder, "inputs.json"), inputs);
    console.log(`Checksum of runner, load test, chart, config and images: ${inputs.checksum}`);
    const records: RunRecord[] = [];
    const started = Date.now();
    for (const [i, { failure, setting }] of plan.entries()) {
      if (signal.aborted) break;
      console.log(`\nTest ${i + 1} of ${plan.length}: failure ${failure}, removed ${setting?.name ?? "nothing (normal)"}`);
      // A run that is not valid is kept, explained and repeated once. A surprising result is valid.
      for (const repeat of [false, true]) {
        if ((await readInputs()).checksum !== inputs.checksum) throw new Error(`${CHANGED}, so it was stopped.`);
        if (repeat) console.log("  Repeating this run once");
        const record = await doRun(
          { batch, position: i + 1, setting, failure, settings, normalFields, imageTag, inputs: inputs.checksum, repeat,
            attempt: repeat ? 2 : 1, round: null, momentMs: null },
          batchFolder, signal,
        );
        records.push(record);
        printResult(record);
        await withDatabase((pool) => storeRuns(pool, [record]));
        if (record.status === "valid" || signal.aborted) break;
      }
    }
    console.log(`\n${report(records)}\n`);
    const count = (status: string) => records.filter((r) => r.status === status).length;
    console.log(`Finished ${records.length} runs for ${plan.length} planned tests in ${Math.round((Date.now() - started) / 60_000)} minutes: ${count("valid")} valid, ${count("invalid")} invalid, ${count("failed")} failed.`);
    console.log(`Raw results: ${path.relative(process.cwd(), batchFolder)}`);
    if (signal.aborted) process.exitCode = 130;
    else if (count("valid") < plan.length) process.exitCode = 1;
  });
}

await main(async () => {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      setting: { type: "string" }, failure: { type: "string" },
      practice: { type: "boolean", default: false }, seed: { type: "string" }, resume: { type: "string" },
      experiment: { type: "string" }, rules: { type: "string" },
      rounds: { type: "string" }, batch: { type: "string" }, watched: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false }, help: { type: "boolean", default: false },
    },
  });
  const [command, argument] = positionals;
  if (values.help) console.log(USAGE);
  else if (command === undefined) await experiment(values, values["dry-run"]);
  else if (command === "judge") {
    if (argument && values.rules) await rejudge(argument, Number(values.rules));
    else if (argument) await concludeBatch(argument);
    else {
      if (values.resume !== undefined && (values.practice || values.seed !== undefined || values.experiment !== undefined)) throw new Error("--resume continues a saved plan, so it cannot be combined with --practice, --seed or --experiment");
      const { setting, failure, rounds, batch } = values;
      const given = [setting, failure, rounds, batch].filter((v) => v !== undefined).length;
      if (given !== 0 && (given !== 4 || values.resume !== undefined || values.experiment !== undefined || values.practice)) throw new Error("--setting, --failure, --rounds and --batch belong together, without --resume, --experiment or --practice");
      const one = given === 4 ? { setting: setting!, failure: failure!, rounds: Number(rounds), batch: batch! } : undefined;
      await verdictExperiment({ one, watched: values.watched, experiment: values.experiment ?? "phase-3b", practice: values.practice, seed: values.seed, resume: values.resume, dryRun: values["dry-run"] });
    }
  } else if (command === "cleanup") {
    await requireCluster();
    const releaseLock = await takeLock();
    await recover().finally(releaseLock);
  } else if (command === "import") {
    const records = (await readRuns()).map(({ record }) => record).filter((r) => r.status !== "running");
    const plans = await Promise.all([...new Set(records.map((r) => r.batch))].map((batch) => readPlan(batch).catch(() => null)));
    if (await withDatabase(async (pool) => {
      for (const plan of plans) if (plan) await storePlan(pool, plan);
      await storeRuns(pool, records);
    })) console.log(`Imported ${records.length} runs.`);
    else process.exitCode = 1;
  } else if (command === "report") {
    const records = (await readRuns()).map(({ record }) => record).filter((r) => argument || !r.round);
    const batch = argument ?? records.at(-1)?.batch;
    const chosen = records.filter((r) => r.batch === batch);
    if (chosen.length === 0) throw new Error("There are no results for that batch.");
    console.log(report(chosen));
  } else throw new Error(`Unknown command "${command}"\n${USAGE}`);
});
