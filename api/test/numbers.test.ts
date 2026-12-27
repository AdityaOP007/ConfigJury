// Every number and verdict: API = database = CSV files = written reports.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { connect } from "../src/database.ts";
import { allBatches, allSettings, oneRun, oneSetting } from "../src/results.ts";
import { BATCHES, cell, csv, csvRun, reportTable, reportVerdicts, ROUND_TABLES } from "./sources.ts";

const database = connect();
after(() => database.close());
const { settings } = await allSettings(database.query);
const pages = new Map(await Promise.all(settings.map(async (s) => [s.name, (await oneSetting(database.query, s.name))!] as const)));

test("all nine settings have the verdict of the final report", () => {
  const report = reportVerdicts();
  assert.equal(report.size, 9);
  assert.deepEqual(new Map(settings.map((s) => [s.name, s.verdict] as [string, string]).sort()), new Map([...report].sort()));
  for (const s of settings) assert.equal(pages.get(s.name)!.verdict, s.verdict);
});

test("every verdict that is shown is the saved one", async () => {
  const saved = await database.query<{ batch_id: string; setting: string; failure: string; verdict: string; reason: string }>("SELECT batch_id, setting, failure, verdict, reason FROM verdicts WHERE batch_id NOT LIKE 'web-%' AND batch_id NOT LIKE 'hand-%'");
  assert.equal(saved.length, 40);
  let seen = 0;
  for (const v of saved) {
    const overall = pages.get(v.setting)!.overall.find((o) => o.batch === v.batch_id)!;
    if (v.failure === "overall") assert.equal(overall.verdict, v.verdict);
    else {
      assert.deepEqual(overall.failures.find((f) => f.failure === v.failure), { failure: v.failure, verdict: v.verdict, reason: v.reason });
      const shown = pages.get(v.setting)!.tests.find((t) => t.failure === v.failure)!.batches.find((b) => b.batch === v.batch_id)!;
      assert.deepEqual([shown.verdict, shown.reason], [v.verdict, v.reason]);
      assert.match(v.reason, new RegExp(`clearly worse in ${shown.worse} `));
    }
    seen++;
  }
  assert.equal(seen, [...pages.values()].reduce((n, p) => n + p.overall.length + p.tests.reduce((m, t) => m + t.batches.length, 0), 0));
});

test("every round matches the CSV files", () => {
  let rounds = 0;
  for (const [name, page] of pages) for (const t of page.tests) for (const b of t.batches) for (const r of b.rounds) {
    for (const [side, setting] of [[r.normal, "normal"], [r.changed, name]] as const) {
      const line = csvRun(b.batch, t.failure, r.round, setting);
      assert.equal(side.affected, Number(line.affected));
      assert.equal(side.readyAgainSeconds, line.ready_again_seconds === "" ? null : Number(line.ready_again_seconds));
      assert.equal(side.noisy !== null, line.noisy !== "");
      assert.equal(r.momentMs, Number(line.planned_moment_ms));
      if (line.recovered) assert.equal(side.recovered, line.recovered === "true");
      assert.ok(side.run.startsWith(`${b.batch}/${line.position!.padStart(2, "0")}-`));
    }
    assert.equal(r.extra, r.changed.affected - r.normal.affected);
    rounds++;
  }
  assert.equal(rounds, 240); // 12 pairs of setting and failure, 2 batches, 10 rounds.
});

test("every round matches the tables in the reports", () => {
  let cells = 0;
  for (const { file, heading, failure, batches, settings: names } of ROUND_TABLES) {
    const rows = reportTable(file, heading);
    assert.equal(rows.length, 10);
    rows.forEach((row, i) => names.forEach((name, s) => batches.forEach((batch, b) => {
      const round = pages.get(name)!.tests.find((t) => t.failure === failure)!.batches.find((x) => x.batch === batch)!.rounds[i]!;
      const [normal, changed] = [cell(row[1 + b]!), cell(row[3 + s * 2 + b]!)];
      assert.equal(round.momentMs, Number(row[0]));
      assert.equal(round.normal.affected, normal.affected);
      assert.deepEqual([round.changed.affected, round.extra], [changed.affected, changed.extra]);
      if (file.includes("3B")) assert.equal(round.changed.recovered, !changed.lost);
      cells++;
    })));
  }
  assert.equal(cells, 240);
});

test("recovery times match the report", () => {
  const rows = reportTable("runner/REPORT-3B.md", "## Did the frozen pod recover?");
  const { batches } = pages.get("liveness-probe")!.tests[0]!;
  rows.forEach((row, i) => batches.forEach((b, k) => {
    assert.equal(b.rounds[i]!.normal.readyAgainSeconds!.toFixed(1), row[1 + k]);
    assert.equal(b.rounds[i]!.changed.readyAgainSeconds, null);
    assert.equal(row[3 + k], "never");
  }));
});

test("the batches match the reports, the rules and the CSV files", async () => {
  const { batches } = await allBatches(database.query);
  const real = batches.filter((b) => b.kind === "verdict");
  assert.deepEqual(real.map((b) => b.id).sort(), BATCHES);
  for (const [file, ids] of [["runner/REPORT-3A.md", BATCHES.slice(0, 2)], ["runner/REPORT-3B.md", BATCHES.slice(2)]] as const) {
    const rows = reportTable(file, "## Quality of the runs");
    const value = (start: string, k: number) => rows.find((r) => r[0]!.startsWith(start))![1 + k]!.replaceAll("`", "");
    ids.forEach((id, k) => {
      const b = real.find((x) => x.id === id)!, lines = csv(id);
      assert.equal(value("Name", k), id);
      assert.equal(b.seed, value("Seed", k));
      assert.equal(String(b.noisy), value("Noisy", k));
      assert.equal(b.noisy, lines.filter((l) => l.noisy !== "").length);
      assert.equal(b.valid, lines.filter((l) => l.status === "valid").length);
      assert.equal(String(b.markersSurvived), value("Marker orders that survived", k));
      assert.equal(b.slipped === null ? undefined : String(b.slipped), file.includes("3B") ? value("Slipped", k) : undefined);
      assert.deepEqual([b.planned, b.runs], [80, 80]);
      assert.ok(lines.every((l) => b.testChecksum!.startsWith(l.inputs!)));
    });
  }
});

test("single runs match the CSV files", async () => {
  for (const batch of BATCHES) {
    const lines = csv(batch);
    const ids = await database.query<{ id: string; position: number }>("SELECT id, position FROM runs WHERE batch_id = $1", [batch]);
    assert.equal(ids.length, 80);
    await Promise.all(ids.map(async ({ id, position }) => {
      const run = (await oneRun(database.query, id))!, line = lines.find((l) => +l.position! === position)!;
      assert.deepEqual([run.requests, run.failed, run.slow, run.round, run.removedSetting ?? "normal", run.failure, run.status],
        [+line.requests!, +line.failed!, +line.slow!, +line.round!, line.removed_setting, line.failure, line.status]);
      assert.equal(run.markerSurvived, line.marker_survived === "true");
    }));
  }
});
