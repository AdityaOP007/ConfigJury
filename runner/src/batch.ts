// The verdict experiment: many rounds in random order, which can be resumed.
import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { RESULTS, readRuns, saveJson } from "./cleanup.ts";
import { RUNNER, loadExperiment, loadSettings } from "./config.ts";
import { storePlan, storeRuns, storeVerdicts } from "./database.ts";
import { FULL_ROUNDS, PRACTICE_ROUNDS, VERDICT_FAILURES, nextAttempt, planRuns, testsOf, type Plan, type Tests } from "./plan.ts";
import { alreadyNeeded, judgePlan } from "./rounds.ts";
import { doRun, type RunRecord } from "./run.ts";
import { CHANGED, estimate, prepare, printResult, withDatabase, withSession } from "./session.ts";
import { LATEST_RULES } from "./verdict.ts";
import { attemptsAt, isFinished, toCsv, verdictReport } from "./verdict-report.ts";

const rulesFile = (version: number) => path.join(RUNNER, version === 1 ? "VERDICT-RULES.md" : `VERDICT-RULES-V${version}.md`);
export const EVIDENCE = path.join(RUNNER, "evidence");

async function readRules(version: number): Promise<{ rulesVersion: number; rulesChecksum: string }> {
  const file = rulesFile(version);
  const text = await readFile(file, "utf8");
  const rulesVersion = Number(/^Rules version: (\d+)$/m.exec(text)?.[1]);
  if (rulesVersion !== version) throw new Error(`${file} does not say "Rules version: ${version}"`);
  return { rulesVersion, rulesChecksum: createHash("sha256").update(text).digest("hex") };
}

export async function readPlan(batch: string): Promise<Plan> {
  if (!/^[\w-]+$/.test(batch)) throw new Error(`"${batch}" is not a batch name`);
  return JSON.parse(await readFile(path.join(RESULTS, batch, "plan.json"), "utf8").catch(() => {
    throw new Error(`There is no verdict experiment "${batch}" in runner/results`);
  }));
}

const readBatch = async (batch: string): Promise<RunRecord[]> =>
  (await readRuns()).map(({ record }) => record).filter((r) => r.batch === batch);

export interface BatchOptions {
  experiment: string;
  practice: boolean;
  seed?: string;
  resume?: string;
  dryRun: boolean;
}

export async function verdictExperiment(options: BatchOptions): Promise<void> {
  const settings = await loadSettings();
  const resumed = options.resume === undefined ? null : await readPlan(options.resume);
  const chosen = resumed ? null : await loadExperiment(options.experiment, settings, VERDICT_FAILURES);
  const tests = resumed ? testsOf(resumed) : (chosen!.tests as Tests);
  const { imageTag, normalFields } = await prepare(settings);

  const practice = resumed?.practice ?? options.practice;
  const rounds = practice ? PRACTICE_ROUNDS : FULL_ROUNDS;
  const seed = resumed?.seed ?? options.seed ?? randomBytes(4).toString("hex");
  const runs = resumed?.runs ?? planRuns(seed, tests, rounds);
  console.log(`Plan: ${estimate(runs, settings)}${practice ? ", PRACTICE" : ""}, seed ${seed}, image ${imageTag}`);
  if (options.dryRun) {
    for (const r of runs) console.log(`  ${String(r.position).padStart(2)}. ${r.failure.padEnd(6)} round ${String(r.round).padStart(2)}  moment ${String(r.momentMs).padStart(3)} ms  removed: ${r.setting ?? "nothing (normal)"}`);
    console.log("Dry run: nothing was changed.");
    return;
  }

  await withSession(imageTag, async ({ signal, readInputs }) => {
    const inputs = await readInputs();
    let plan: Plan;
    if (resumed) {
      if (inputs.checksum !== resumed.inputs) throw new Error(`${CHANGED}, so it cannot be resumed. Start a new batch.`);
      plan = resumed;
    } else {
      const batch = `${practice ? "practice-" : ""}${new Date().toISOString().slice(0, 19).replaceAll(/[-:]/g, "")}`;
      plan = { batch, practice, seed, ...(await readRules(LATEST_RULES)), inputs: inputs.checksum, imageTag,
        settings: [...new Set(Object.values(tests).flat())], tests, stopIfNeeded: chosen!.stopIfNeeded, rounds, runs };
      await mkdir(path.join(RESULTS, batch));
      await saveJson(path.join(RESULTS, batch, "inputs.json"), inputs);
      // The complete order is saved before the first run.
      await saveJson(path.join(RESULTS, batch, "plan.json"), plan);
    }
    const folder = path.join(RESULTS, plan.batch);
    const records = await readBatch(plan.batch);
    console.log(`Batch ${plan.batch}. Rules version ${plan.rulesVersion}. Checksum of everything: ${plan.inputs}`);
    if (resumed) console.log(`Resuming: ${plan.runs.filter((r) => nextAttempt(attemptsAt(records, r.position)) === null).length} of ${plan.runs.length} places are finished.`);
    await withDatabase((pool) => storePlan(pool, plan));

    for (const run of plan.runs) {
      for (let next = nextAttempt(attemptsAt(records, run.position)); next && !signal.aborted; next = nextAttempt(attemptsAt(records, run.position))) {
        if ((await readInputs()).checksum !== plan.inputs) throw new Error(`${CHANGED}, so it was stopped.`);
        console.log(`\nRun ${run.position} of ${plan.runs.length}: ${run.failure} round ${run.round}, moment ${run.momentMs} ms, removed ${run.setting ?? "nothing (normal)"}${next.attempt > 1 ? ` (attempt ${next.attempt})` : ""}`);
        const record = await doRun({
          batch: plan.batch, position: run.position, setting: settings.find((s) => s.name === run.setting) ?? null,
          failure: run.failure, settings, normalFields, imageTag, inputs: plan.inputs, repeat: next.repeat,
          attempt: next.attempt, round: run.round, momentMs: run.momentMs,
        }, folder, signal);
        records.push(record);
        printResult(record);
        await withDatabase((pool) => storeRuns(pool, [record]));
        const control = plan.stopIfNeeded;
        if (control && alreadyNeeded(plan, records, control)) {
          console.log(`\n${verdictReport(plan, records)}\n`);
          throw new Error(`"${control}" is known to do nothing, but is judged NEEDED. Something is wrong with the test, so it was stopped.`);
        }
      }
    }
    if (signal.aborted) {
      console.log(`\nStopped. To continue: pnpm run experiment judge --resume ${plan.batch}`);
      process.exitCode = 130;
      return;
    }
    await concludeBatch(plan.batch);
  });
}

/** Judges a batch from its raw files, saves the verdicts and the CSV, and prints both. */
export async function concludeBatch(batch: string): Promise<void> {
  const plan = await readPlan(batch);
  const records = await readBatch(batch);
  console.log(`\n${verdictReport(plan, records)}\n`);
  if (!isFinished(plan, records)) return;
  if (plan.practice) {
    await writeFile(path.join(RESULTS, batch, "runs.csv"), toCsv(records));
    return;
  }
  const rules = await readRules(plan.rulesVersion);
  if (rules.rulesChecksum !== plan.rulesChecksum) throw new Error("The rules changed after this batch started, so no verdict is given.");
  await mkdir(EVIDENCE, { recursive: true });
  await writeFile(path.join(EVIDENCE, `${batch}.csv`), toCsv(records));
  console.log(`Every run: runner/evidence/${batch}.csv`);
  const stored = await withDatabase(async (pool) => {
    await storePlan(pool, plan);
    await storeRuns(pool, records);
    await storeVerdicts(pool, plan, judgePlan(plan, records));
  });
  if (stored) console.log("The verdicts and their evidence are in the results database.");
}

/** Judges a finished batch by another version of the rules. Prints the result and saves nothing. */
export async function rejudge(batch: string, version: number): Promise<void> {
  const [plan, records] = [await readPlan(batch), await readBatch(batch)];
  await readRules(version);
  console.log(`Batch ${batch}, made with rules version ${plan.rulesVersion}, judged by version ${version}. Nothing is saved.\n`);
  console.log(verdictReport(plan, records, version));
}
