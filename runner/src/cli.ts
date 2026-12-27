// The command line. Start it with: pnpm run experiment
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { loadImage, main, requireCluster } from "../../scripts/lib.mjs";
import { concludeBatch, nameByHand, readPlan, rejudge, verdictExperiment } from "./batch.ts";
import { RESULTS, readRuns, saveJson, takeLock } from "./cleanup.ts";
import { imageOf, ready } from "./check.ts";
import type { Setting } from "./config.ts";
import { storePlan, storeRuns } from "./database.ts";
import { FAILURES, type Failure } from "./failures.ts";
import { fingerprint } from "./inputs.ts";
import { SHOP } from "./project.ts";
import { report } from "./report.ts";
import { doRun, type RunRecord } from "./run.ts";
import { CHANGED, estimate, printResult, recover, withDatabase, withSession } from "./session.ts";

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
  --stand-in <setting>  with --rules 3: the copy without this setting stands in for the second normal copy
  --practice            2 rounds of each failure, stored apart, never used for a verdict
  --seed <text>         use this seed for the random order
  --resume <batch>      continue an interrupted batch
Options for judge, for one setting in one failure of any project:
  --project <name>      a folder in projects/ (default: sample-shop)
  --setting <name>, --failure <type>
  --rounds <1 or 10>    1 is a quick look without a verdict, 10 a full test (default: 10)
Options for judge that the website uses:
  --batch <web-...>     the name of the results
  --watched             report the progress in a file, and stop when the standard input closes
Options without a command:
  --setting <name>      test only this setting, plus the normal copy
  --failure <type>      only this failure: ${FAILURES.join(", ")}
For both:
  --dry-run             show the plan and the estimated time, change nothing`;

async function experiment(only: { setting?: string; failure?: string }, dryRun: boolean): Promise<void> {
  const { project, facts, imageTag, checked } = await ready(SHOP);
  const { settings } = facts;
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
  console.log(`Plan: ${estimate(plan.map((p) => ({ failure: p.failure, setting: p.setting?.name ?? null })), { ...facts, readyMs: checked.readyMs, extraSeconds: checked.extraSeconds })}, image ${imageTag}`);
  plan.forEach(({ failure, setting }, i) =>
    console.log(`  ${String(i + 1).padStart(2)}. failure: ${failure.padEnd(6)}  removed: ${setting ? `${setting.name} (${setting.path})` : "nothing (normal)"}`),
  );
  if (dryRun) {
    console.log("Dry run: nothing was changed.");
    return;
  }

  await withSession(async ({ signal, loadImage: k6 }) => {
    const own = imageOf(project, imageTag);
    for (const image of [own, ...facts.otherImages]) await loadImage(image);
    const readInputs = () => fingerprint(project, [own, k6, ...facts.otherImages]);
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
          { batch, position: i + 1, setting, failure, project, facts, readyMs: checked.readyMs, imageTag, inputs: inputs.checksum, repeat,
            attempt: repeat ? 2 : 1, round: null, momentMs: null },
          batchFolder, signal,
        );
        records.push(record);
        printResult(record);
        await withDatabase(SHOP, (pool) => storeRuns(pool, [record]));
        if (record.status === "valid" || signal.aborted) break;
      }
    }
    console.log(`\n${report(records)}\n`);
    const count = (status: string) => records.filter((r) => r.status === status).length;
    console.log(`Finished ${records.length} runs for ${plan.length} planned tests in ${Math.round((Date.now() - started) / 60_000)} minutes: ${count("valid")} valid, ${count("invalid")} invalid, ${count("failed")} failed.`);
    console.log(`Raw results: ${path.relative(process.cwd(), batchFolder)}`);
    if (signal.aborted) process.exitCode = 130;
    else if (count("valid") < plan.length) process.exitCode = 1;
  }, { database: SHOP });
}

await main(async () => {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      setting: { type: "string" }, failure: { type: "string" },
      practice: { type: "boolean", default: false }, seed: { type: "string" }, resume: { type: "string" },
      experiment: { type: "string" }, rules: { type: "string" }, "stand-in": { type: "string" }, project: { type: "string" },
      rounds: { type: "string" }, batch: { type: "string" }, watched: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false }, help: { type: "boolean", default: false },
    },
  });
  const [command, argument] = positionals;
  if (values.help) console.log(USAGE);
  else if (command === undefined) await experiment(values, values["dry-run"]);
  else if (command === "judge") {
    if (argument && values.rules) await rejudge(argument, Number(values.rules), values["stand-in"] ?? null);
    else if (argument) await concludeBatch(argument);
    else {
      if (values.resume !== undefined && (values.practice || values.seed !== undefined || values.experiment !== undefined)) throw new Error("--resume continues a saved plan, so it cannot be combined with --practice, --seed or --experiment");
      const { project = SHOP, setting, failure, rounds = "10", batch = nameByHand(project) } = values;
      const single = [values.project, setting, failure, values.rounds, values.batch].some((v) => v !== undefined);
      if (single && (setting === undefined || failure === undefined || values.resume !== undefined || values.experiment !== undefined || values.practice)) throw new Error("One test needs --setting and --failure, and cannot be combined with --resume, --experiment or --practice");
      const one = single ? { project, setting: setting!, failure: failure!, rounds: Number(rounds), batch } : undefined;
      await verdictExperiment({ one, watched: values.watched, experiment: values.experiment ?? "phase-3b", practice: values.practice, seed: values.seed, resume: values.resume, dryRun: values["dry-run"] });
    }
  } else if (command === "cleanup") {
    await requireCluster();
    const releaseLock = await takeLock();
    await recover().finally(releaseLock);
  } else if (command === "import") {
    const records = (await readRuns()).map(({ record }) => record).filter((r) => r.status !== "running");
    const plans = await Promise.all([...new Set(records.map((r) => r.batch))].map((batch) => readPlan(batch).catch(() => null)));
    for (const project of new Set(records.map((r) => r.project ?? SHOP))) {
      const own = records.filter((r) => (r.project ?? SHOP) === project);
      if (await withDatabase(project, async (pool) => {
        for (const plan of plans) if (plan && (plan.project ?? SHOP) === project) await storePlan(pool, plan);
        await storeRuns(pool, own);
      })) console.log(`Imported ${own.length} runs of ${project}.`);
      else process.exitCode = 1;
    }
  } else if (command === "report") {
    const records = (await readRuns()).map(({ record }) => record).filter((r) => argument || !r.round);
    const batch = argument ?? records.at(-1)?.batch;
    const chosen = records.filter((r) => r.batch === batch);
    if (chosen.length === 0) throw new Error("There are no results for that batch.");
    console.log(report(chosen));
  } else throw new Error(`Unknown command "${command}"\n${USAGE}`);
});
