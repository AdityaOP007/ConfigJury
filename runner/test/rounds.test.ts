import assert from "node:assert/strict";
import { test } from "node:test";
import { nextAttempt, planRuns, type Plan, type Tests } from "../src/plan.ts";
import { alreadyNeeded, judgePlan, pairRounds } from "../src/rounds.ts";
import type { RunRecord } from "../src/run.ts";
import { toCsv, verdictReport } from "../src/verdict-report.ts";

const SETTINGS = ["one", "two", "three"];
const OLD: Tests = { gentle: SETTINGS, crash: SETTINGS };
const makePlan = (practice = false): Plan => ({
  batch: "b", practice, seed: "s", rulesVersion: 1, rulesChecksum: "r", inputs: "i", imageTag: "t", settings: SETTINGS,
  rounds: 10, runs: planRuns("s", OLD, 10),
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
  assert.deepEqual(planRuns("a", OLD, 10), planRuns("a", OLD, 10));
  assert.notDeepEqual(planRuns("a", OLD, 10), planRuns("b", OLD, 10));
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
  assert.equal(two!.failures.crash!.judgement.present, 9);
  assert.equal(two!.failures.crash!.judgement.verdict, "UNPROVEN");
  assert.equal(two!.failures.gentle!.judgement.verdict, "NO EFFECT FOUND");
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

// ---- Phase 3B ----
const NEW: Tests = { freeze: ["live", "control"], stall: ["pool", "control"] };
const newPlan = (): Plan => ({
  batch: "n", practice: false, seed: "s", rulesVersion: 2, rulesChecksum: "r", inputs: "i", imageTag: "t",
  settings: ["live", "control", "pool"], tests: NEW, stopIfNeeded: "control", rounds: 10, runs: planRuns("s", NEW, 10),
});
const newRecords = (plan: Plan, change: (r: RunRecord) => void = () => {}): RunRecord[] =>
  plan.runs.map((run) => {
    const record = {
      ...run, id: `n/${run.position}`, batch: "n", status: "valid", reasons: [], inputs: "i", imageTag: "t", attempt: 1, startedAt: "now", noisy: [],
      markerSurvived: true, recovered: true, metrics: { failed: 70, slow: 0, dropped: 0 },
      situations: Object.fromEntries(plan.settings.map((s) => [s, { happened: true, evidence: "e" }])),
    } as unknown as RunRecord;
    change(record);
    return record;
  });

test("each failure has its own settings, and freeze moments spread over both probes' beats", () => {
  const { runs } = newPlan();
  assert.equal(runs.length, 60);
  const freeze = runs.filter((r) => r.failure === "freeze");
  assert.deepEqual(new Set(freeze.map((r) => r.setting)), new Set([null, "live", "control"]));
  const moments = [...new Set(freeze.map((r) => r.momentMs))].sort((a, b) => a - b);
  assert.deepEqual(moments, [250, 1750, 3250, 4750, 6250, 7750, 9250, 10750, 12250, 13750]);
  const spread = (beat: number) => moments.map((m) => m % beat).sort((a, b) => a - b);
  assert.deepEqual(spread(5000), [250, 750, 1250, 1750, 2250, 2750, 3250, 3750, 4250, 4750]);
  assert.equal(new Set(spread(10_000)).size, 10);
  assert.deepEqual(new Set(runs.filter((r) => r.failure === "stall").map((r) => r.momentMs)), new Set([0, 100, 200, 300, 400, 500, 600, 700, 800, 900]));
});
test("a copy that never recovers makes the setting NEEDED, although users notice nothing", () => {
  const plan = newPlan();
  const results = judgePlan(plan, newRecords(plan, (r) => { if (r.setting === "live") r.recovered = false; }));
  assert.deepEqual(results.map((r) => [r.setting, r.overall.verdict]), [["live", "NEEDED"], ["control", "NO EFFECT FOUND"], ["pool", "NO EFFECT FOUND"]]);
  assert.deepEqual(Object.keys(results[0]!.failures), ["freeze"]);
});
test("nothing is lost if the normal copy did not recover either", () => {
  const plan = newPlan();
  assert.equal(judgePlan(plan, newRecords(plan, (r) => { r.recovered = false; }))[0]!.overall.verdict, "UNPROVEN");
});
test("a probe is proven in the normal copy only, everything else in both", () => {
  const plan = newPlan();
  const unmeasurable = newRecords(plan, (r) => { if (r.setting) r.situations![r.setting] = { happened: null, unmeasurable: true, evidence: "" }; });
  assert.equal(judgePlan(plan, unmeasurable)[0]!.overall.verdict, "NO EFFECT FOUND");
  const unknown = newRecords(plan, (r) => { if (r.setting) r.situations![r.setting] = { happened: null, evidence: "" }; });
  assert.equal(judgePlan(plan, unknown)[0]!.overall.verdict, "UNPROVEN");
  const notInNormal = newRecords(plan, (r) => { if (!r.setting) r.situations!.live = { happened: false, evidence: "" }; });
  assert.equal(judgePlan(plan, notInNormal)[0]!.overall.verdict, "UNPROVEN");
});
test("the control stops the batch at the ninth bad round, not before", () => {
  const plan = newPlan();
  const bad = newRecords(plan, (r) => { if (r.setting === "control" && r.failure === "stall") r.metrics!.failed = 200; });
  assert.equal(alreadyNeeded(plan, bad.filter((r) => r.failure === "freeze" || r.round! <= 8), "control"), false);
  assert.equal(alreadyNeeded(plan, bad.filter((r) => r.failure === "freeze" || r.round! <= 9), "control"), true);
});
test("Phase 3A runs can be judged by version 2: recovery follows from their times", () => {
  const plan = makePlan();
  const records = makeRecords(plan, () => 0);
  for (const r of records) Object.assign(r, { loadStartedAt: 1000, failureAt: 31_000, readyAgainSeconds: r.setting === "one" ? 70 : 2 });
  assert.equal(judgePlan(plan, records)[0]!.overall.verdict, "NO EFFECT FOUND");
  assert.equal(judgePlan(plan, records, 2)[0]!.overall.verdict, "NEEDED");
});
test("old CSV files keep their columns, new ones get more", () => {
  const [old, now] = [makePlan(), newPlan()];
  assert.ok(toCsv(makeRecords(old, () => 0)).split("\n")[0]!.endsWith(",image,inputs"));
  assert.match(toCsv(newRecords(now)).split("\n")[0]!, /,recovered,/);
});
