// The verdict experiment: many rounds in random order, which can be resumed.
import { createHash, randomBytes } from "node:crypto";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { loadImage } from "../../scripts/lib.mjs";
import { imageOf, ready } from "./check.ts";
import { RESULTS, readRuns, saveJson } from "./cleanup.ts";
import type { Facts } from "./chart.ts";
import { RUNNER, loadExperiment } from "./config.ts";
import { storePlan, storeRuns, storeVerdicts } from "./database.ts";
import { FULL_ROUNDS, PRACTICE_ROUNDS, VERDICT_FAILURES, attemptsAt, beatOf, isPlaceDone, nextAttempt, nextPlace, placesOf, planRuns, testsOf, type Plan, type Tests, type VerdictFailure } from "./plan.ts";
import { fingerprint } from "./inputs.ts";
import { report, reportTo } from "./progress.ts";
import { SHOP } from "./project.ts";
import { waitForQuietDisk } from "./quiet.ts";
import { alreadyNeeded, judgePlan } from "./rounds.ts";
import { doRun, type RunRecord } from "./run.ts";
import { CHANGED, estimate, estimateSeconds, printResult, waitSeconds, withDatabase, withSession } from "./session.ts";
import { LATEST_RULES, limitFor } from "./verdict.ts";
import { isFinished, toCsv, verdictReport } from "./verdict-report.ts";

const rulesFile = (version: number) => path.join(RUNNER, version === 1 ? "VERDICT-RULES.md" : `VERDICT-RULES-V${version}.md`);
export const EVIDENCE = path.join(RUNNER, "evidence");
/** For Git: the checksums of everything a batch tested. They show later whether its verdict is out of date. */
export const INPUTS = path.join(EVIDENCE, "inputs");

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

/** One setting in one failure, started from the website or by hand. */
export interface OneTest {
  project: string;
  setting: string;
  failure: string;
  /** 10 rounds give a verdict. 1 round is a quick look and never does. */
  rounds: number;
  /** Chosen by the worker, so that it knows what to resume. */
  batch: string;
}
/** These batches are kept apart from the original ones, which are behind the reports. */
export const isWeb = (batch: string) => batch.startsWith("web-");
export const isByHand = (batch: string) => batch.startsWith("hand-");
export const nameByHand = (project: string) => `hand-${project}-${new Date().toISOString().slice(0, 19).replaceAll(/[-:]/g, "")}`;

function testsOfOne({ setting, failure, rounds, batch }: OneTest, { settings, gone }: Facts): Tests {
  const found = settings.find((s) => s.name === setting);
  if (gone.includes(setting)) throw new Error(`"${setting}" was already removed from the values, so there is nothing to test`);
  if (!found) throw new Error(`Unknown setting "${setting}". Use one of: ${settings.filter((s) => s.failures.length > 0).map((s) => s.name).join(", ")}`);
  if (!(found.failures as string[]).includes(failure)) throw new Error(found.failures.length === 0 ? `"${setting}" cannot be tested` : `"${setting}" is not tested with "${failure}". Use: ${found.failures.join(", ")}`);
  if (rounds !== 1 && rounds !== FULL_ROUNDS) throw new Error(`--rounds must be 1 or ${FULL_ROUNDS}`);
  if (!/^(web-\d{1,9}|hand-[a-z0-9-]{1,30})-\d{8}T\d{6}$/.test(batch)) throw new Error(`"${batch}" is not a name for such a batch`);
  return { [failure]: [setting] };
}

export interface BatchOptions {
  experiment: string;
  one?: OneTest;
  /** Started by the website's worker: report the progress, and stop when the worker is gone. */
  watched?: boolean;
  practice: boolean;
  seed?: string;
  resume?: string;
  dryRun: boolean;
}

export async function verdictExperiment(options: BatchOptions): Promise<void> {
  const resumed = options.resume === undefined ? null : await readPlan(options.resume);
  const { one, watched = false } = options;
  if (resumed && resumed.rulesVersion !== LATEST_RULES) throw new Error(`${CHANGED}, so it cannot be resumed. Start a new batch.`);
  const { project, facts, imageTag, checked } = await ready(resumed?.project ?? one?.project ?? SHOP);
  const { settings } = facts;
  const app = { ...facts, readyMs: checked.readyMs, extraSeconds: checked.extraSeconds };
  const chosen = resumed || one ? null : await loadExperiment(options.experiment, settings, VERDICT_FAILURES);
  const tests = resumed ? testsOf(resumed) : one ? testsOfOne(one, facts) : (chosen!.tests as Tests);

  const practice = resumed?.practice ?? (one ? one.rounds === 1 : options.practice);
  const rounds = one ? one.rounds : practice ? PRACTICE_ROUNDS : FULL_ROUNDS;
  const seed = resumed?.seed ?? options.seed ?? randomBytes(4).toString("hex");
  // A quick look is the first round of a full plan, so it uses one of the ten usual moments.
  const beat = beatOf(facts);
  const runs = resumed?.runs ?? (one?.rounds === 1 ? planRuns(seed, tests, FULL_ROUNDS, { beat, rules: LATEST_RULES }).slice(0, 2) : planRuns(seed, tests, rounds, { second: true, beat, rules: LATEST_RULES }));
  // Calculated before the first run, and saved with the plan.
  const limits = resumed?.limits ?? Object.fromEntries(Object.keys(tests).map((f) => [f, limitFor(facts, f)]));
  console.log(`Plan: ${estimate(runs, app)}${practice ? ", PRACTICE" : ""}, seed ${seed}, image ${imageTag}. "Clearly worse" means at least: ${Object.entries(limits).map(([f, l]) => `${l} (${f})`).join(", ")}`);
  if (!practice) {
    const [once, each] = [estimateSeconds(runs, app) + waitSeconds(rounds), Math.ceil(estimateSeconds(runs, app) / rounds / 60)];
    console.log(`With the waits for a quiet disk: about ${Math.ceil(once / 60)} minutes. Every noisy round is repeated once, which takes about ${each} minutes more each.`);
  }
  if (options.dryRun) {
    for (const r of runs) console.log(`  ${String(r.position).padStart(2)}. ${r.failure.padEnd(6)} round ${String(r.round).padStart(2)}  moment ${String(r.momentMs).padStart(3)} ms  removed: ${r.setting ?? (r.second ? "nothing (second normal)" : "nothing (normal)")}`);
    console.log("Dry run: nothing was changed.");
    return;
  }

  await withSession(async ({ signal, loadImage: k6 }) => {
    const own = imageOf(project, imageTag);
    for (const image of [own, ...facts.otherImages]) await loadImage(image);
    const readInputs = () => fingerprint(project, [own, k6, ...facts.otherImages]);
    const inputs = await readInputs();
    let plan: Plan;
    if (resumed) {
      if (inputs.checksum !== resumed.inputs) throw new Error(`${CHANGED}, so it cannot be resumed. Start a new batch.`);
      plan = resumed;
    } else {
      const batch = one?.batch ?? `${practice ? "practice-" : ""}${new Date().toISOString().slice(0, 19).replaceAll(/[-:]/g, "")}`;
      plan = { batch, practice, seed, ...(await readRules(LATEST_RULES)), inputs: inputs.checksum, imageTag,
        settings: [...new Set(Object.values(tests).flat())], tests, stopIfNeeded: chosen?.stopIfNeeded ?? null, rounds, runs, project: project.name, limits, lines: Object.fromEntries(settings.map((s) => [s.name, s.path])) };
      await mkdir(path.join(RESULTS, batch));
      await saveJson(path.join(RESULTS, batch, "inputs.json"), inputs);
      // The complete order is saved before the first run.
      await saveJson(path.join(RESULTS, batch, "plan.json"), plan);
    }
    const folder = path.join(RESULTS, plan.batch);
    if (watched) reportTo(path.join(folder, "progress.json"));
    const records = await readBatch(plan.batch);
    console.log(`Batch ${plan.batch}. Rules version ${plan.rulesVersion}. Checksum of everything: ${plan.inputs}`);
    if (resumed) console.log(`Resuming: ${placesOf(plan, records).filter((p) => isPlaceDone(records, p)).length} of ${placesOf(plan, records).length} places are finished.`);
    await withDatabase(project.name, (pool) => storePlan(pool, plan));

    let roundNow = "";
    for (let place = nextPlace(plan, records); place && !signal.aborted; place = nextPlace(plan, records)) {
      const { run, again } = place;
      const next = nextAttempt(attemptsAt(records, run.position, again))!;
      const round = `${run.failure} round ${run.round}${again ? " again" : ""}`;
      const diskWait = !plan.practice && round !== roundNow ? await waitForQuietDisk({ signal }) : undefined;
      if (signal.aborted) break;
      if (diskWait) console.log(`\n${again ? `Round ${run.round} was noisy, so all of it is done again, once. ` : ""}${diskWait.quiet ? "The disk is quiet" : "The disk did not become quiet"}, after ${diskWait.seconds} s of waiting.`);
      roundNow = round;
      if ((await readInputs()).checksum !== plan.inputs) throw new Error(`${CHANGED}, so it was stopped.`);
      console.log(`\nRun ${run.position} of ${plan.runs.length}: ${round}, moment ${run.momentMs} ms, removed ${run.setting ?? (run.second ? "nothing (second normal)" : "nothing (normal)")}${next.attempt > 1 ? ` (attempt ${next.attempt})` : ""}`);
      report({ position: run.position, attempt: next.attempt, again, step: "install" });
      const record = await doRun({
        batch: plan.batch, position: run.position, setting: settings.find((s) => s.name === run.setting) ?? null, second: run.second, again, diskWait,
        failure: run.failure, project, facts, readyMs: checked.readyMs, imageTag, inputs: plan.inputs, repeat: next.repeat,
        attempt: next.attempt, round: run.round, momentMs: run.momentMs,
      }, folder, signal);
      records.push(record);
      printResult(record);
      await withDatabase(project.name, (pool) => storeRuns(pool, [record]));
      const control = plan.stopIfNeeded;
      if (control && alreadyNeeded(plan, records, control)) {
        console.log(`\n${verdictReport(plan, records)}\n`);
        throw new Error(`"${control}" is known to do nothing, but is judged NEEDED. Something is wrong with the test, so it was stopped.`);
      }
    }
    if (signal.aborted) {
      console.log(`\nStopped. To continue: pnpm run experiment judge --resume ${plan.batch}`);
      process.exitCode = 130;
      return;
    }
    await concludeBatch(plan.batch);
  }, { watched, database: project.name });
}

/** Judges a batch from its raw files, saves the verdicts and the CSV, and prints both. */
export async function concludeBatch(batch: string): Promise<void> {
  const plan = await readPlan(batch);
  const records = await readBatch(batch);
  console.log(`\n${verdictReport(plan, records)}\n`);
  if (!isFinished(plan, records)) return;
  if (plan.practice && !isWeb(batch) && !isByHand(batch)) {
    await writeFile(path.join(RESULTS, batch, "runs.csv"), toCsv(records));
    return;
  }
  const rules = await readRules(plan.rulesVersion);
  if (!plan.practice && rules.rulesChecksum !== plan.rulesChecksum) throw new Error("The rules changed after this batch started, so no verdict is given.");
  const csv = isWeb(batch) || plan.practice ? path.join(RESULTS, batch, "runs.csv") : isByHand(batch) ? path.join(EVIDENCE, "apps", `${batch}.csv`) : path.join(EVIDENCE, `${batch}.csv`);
  await mkdir(path.dirname(csv), { recursive: true });
  await writeFile(csv, toCsv(records));
  if (!plan.practice && !isWeb(batch)) {
    await mkdir(INPUTS, { recursive: true });
    await copyFile(path.join(RESULTS, batch, "inputs.json"), path.join(INPUTS, `${batch}.json`));
  }
  console.log(`Every run: ${path.relative(path.dirname(RUNNER), csv)}`);
  const stored = await withDatabase(plan.project ?? SHOP, async (pool) => {
    await storePlan(pool, plan);
    await storeRuns(pool, records);
    if (!plan.practice) await storeVerdicts(pool, plan, judgePlan(plan, records));
  });
  if (stored) console.log(plan.practice ? "Both runs are in the results database. One round gives no verdict." : "The verdicts and their evidence are in the results database.");
}

/** Judges a finished batch by another version of the rules. Prints the result and saves nothing. */
export async function rejudge(batch: string, version: number, standIn: string | null = null): Promise<void> {
  const [plan, records] = [await readPlan(batch), await readBatch(batch)];
  await readRules(version);
  console.log(`Batch ${batch}, made with rules version ${plan.rulesVersion}, judged by version ${version}. Nothing is saved.\n`);
  if (standIn) console.log(`The copy without "${standIn}" stands in for the second normal copy, which this batch does not have.\n`);
  console.log(verdictReport(plan, records, version, standIn));
}
