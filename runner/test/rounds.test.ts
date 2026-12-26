import assert from "node:assert/strict";
import { test } from "node:test";
import { nextAttempt, planRuns, type Plan } from "../src/plan.ts";
import { judgePlan, pairRounds } from "../src/rounds.ts";
import type { RunRecord } from "../src/run.ts";
import { toCsv, verdictReport } from "../src/verdict-report.ts";

const SETTINGS = ["one", "two", "three"];
const makePlan = (practice = false): Plan => ({
  batch: "b", practice, seed: "s", rulesVersion: 1, rulesChecksum: "r", inputs: "i", imageTag: "t", settings: SETTINGS,
  rounds: 10, runs: planRuns("s", SETTINGS, 10),
});
/** A complete set of valid runs. `affected` gives the failed requests of each run. */
const makeRecords = (plan: Plan, affected: (setting: string | null) => number): RunRecord[] =>
  plan.runs.map((run) => ({
    ...run, id: `b/${run.position}`, batch: "b", status: "valid", reasons: [], inputs: "i", imageTag: "t", attempt: 1, interrupted: false,
    startedAt: "now", noisy: [], markerSurvived: true, metrics: { failed: affected(run.setting), slow: 0, dropped: 0 },
    situations: Object.fromEntries(SETTINGS.map((s) => [s, { happened: true, evidence: "e" }])),
  }) as unknown as RunRecord);

test("the plan: 80 runs, 4 versions per round, all moments, and the same moment inside a round", () => {
  const { runs } = makePlan();
  assert.equal(runs.length, 80);
  for (const failure of ["gentle", "crash"]) {
    const mine = runs.filter((r) => r.failure === failure);
    assert.deepEqual([...new Set(mine.map((r) => r.momentMs))].sort((a, b) => a - b), [0, 100, 200, 300, 400, 500, 600, 700, 800, 900]);
    for (let round = 1; round <= 10; round++) {
      const four = mine.filter((r) => r.round === round);
      assert.deepEqual(new Set(four.map((r) => r.setting)), new Set([null, ...SETTINGS]));
      assert.equal(new Set(four.map((r) => r.momentMs)).size, 1);
      const places = four.map((r) => r.position);
      assert.equal(Math.max(...places) - Math.min(...places), 3, "a round is not split");
    }
  }
});
test("the seed decides the order", () => {
  assert.deepEqual(planRuns("a", SETTINGS, 10), planRuns("a", SETTINGS, 10));
  assert.notDeepEqual(planRuns("a", SETTINGS, 10), planRuns("b", SETTINGS, 10));
});

test("what to do next: valid is done, a bad run is repeated once, an interruption is free", () => {
  const [valid, invalid, failed, stopped] = [{ status: "valid" }, { status: "invalid" }, { status: "failed" }, { status: "failed", interrupted: true }] as RunRecord[];
  assert.deepEqual(nextAttempt([]), { attempt: 1, repeat: false });
  assert.equal(nextAttempt([valid!]), null);
  assert.deepEqual(nextAttempt([invalid!]), { attempt: 2, repeat: true });
  assert.equal(nextAttempt([invalid!, valid!]), null);
  assert.equal(nextAttempt([invalid!, failed!]), null);
  assert.deepEqual(nextAttempt([stopped!]), { attempt: 2, repeat: false });
  assert.deepEqual(nextAttempt([stopped!, invalid!, stopped!]), { attempt: 4, repeat: true });
});

test("from runs to verdicts", () => {
  const plan = makePlan();
  const records = makeRecords(plan, (s) => ({ one: 46, two: 6, three: 15 })[s ?? ""] ?? 6);
  assert.deepEqual(judgePlan(plan, records).map((r) => r.overall.verdict), ["NEEDED", "NO EFFECT FOUND", "NO EFFECT FOUND"]);
});
test("each run is compared with the normal copy of its own round and failure type", () => {
  const plan = makePlan();
  const records = makeRecords(plan, () => 0);
  for (const r of records) r.metrics!.failed = r.round! * 100 + (r.failure === "crash" ? 5000 : 0) + (r.setting === "one" ? 7 : 0);
  assert.ok(pairRounds(plan, records, "one", "crash").every((p) => p.extra === 7));
});
test("only valid runs count, and a missing normal copy makes the round missing", () => {
  const plan = makePlan();
  const records = makeRecords(plan, () => 0);
  records.find((r) => r.setting === null && r.failure === "crash" && r.round === 3)!.status = "invalid";
  const [, two] = judgePlan(plan, records);
  assert.equal(two!.failures.crash.judgement.present, 9);
  assert.equal(two!.failures.crash.judgement.verdict, "UNPROVEN");
  assert.equal(two!.failures.gentle.judgement.verdict, "NO EFFECT FOUND");
  assert.equal(two!.overall.verdict, "UNPROVEN");
});
test("the situation must be measured in both copies", () => {
  const plan = makePlan();
  for (const setting of [null, "two"]) {
    const records = makeRecords(plan, () => 0);
    records.find((r) => r.setting === setting && r.round === 1)!.situations!.two!.happened = null;
    assert.equal(judgePlan(plan, records)[1]!.overall.verdict, "UNPROVEN");
  }
});
test("practice rounds never give a verdict", () => {
  const plan = makePlan(true);
  assert.throws(() => judgePlan(plan, makeRecords(plan, () => 0)));
  assert.doesNotMatch(verdictReport(plan, makeRecords(plan, () => 0)), /NO EFFECT FOUND|NEEDED/);
});
test("the report names a lost marker order, and an unfinished batch has no verdict", () => {
  const plan = makePlan();
  const records = makeRecords(plan, () => 0);
  records[0]!.markerSurvived = false;
  assert.match(verdictReport(plan, records), /lost or changed: 1[\s\S]*the marker order was lost or changed/);
  assert.match(verdictReport(plan, records.slice(1)), /no verdict yet/);
});
test("the CSV has every attempt on one line", () => {
  const plan = makePlan();
  const records = makeRecords(plan, () => 0);
  records[0]!.reasons = ['bad, "very"\nbad'];
  const lines = toCsv(records).trimEnd().split("\n");
  assert.equal(lines.length, 81);
  assert.ok(lines.some((line) => line.includes('"bad, ""very"" bad"')));
});
