// The original batches, measured, planned and judged again by the code of today. Nothing may differ.
// The raw files are not in Git, so another computer skips this.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { RESULTS } from "../src/cleanup.ts";
import { EVIDENCE, readPlan } from "../src/batch.ts";
import { measure, noise, parseRequests } from "../src/measure.ts";
import { planRuns, testsOf } from "../src/plan.ts";
import { judgePlan } from "../src/rounds.ts";
import type { RunRecord } from "../src/run.ts";
import { toCsv } from "../src/verdict-report.ts";

const VERDICTS: Record<string, Record<string, string>> = {
  "20261225T155003": { "replicas": "NEEDED", "control-orders-enabled": "NEEDED", "control-unused": "NO EFFECT FOUND" },
  "20261225T181735": { "replicas": "NEEDED", "control-orders-enabled": "NEEDED", "control-unused": "NO EFFECT FOUND" },
  "20261226T082015": { "liveness-probe": "NEEDED", "readiness-probe": "NEEDED", "control-unused": "NO EFFECT FOUND", "db-pool-size": "NO EFFECT FOUND", "request-timeout": "NO EFFECT FOUND" },
  "20261226T105414": { "liveness-probe": "NEEDED", "readiness-probe": "NEEDED", "control-unused": "NO EFFECT FOUND", "db-pool-size": "NO EFFECT FOUND", "request-timeout": "NO EFFECT FOUND" },
};

for (const [batch, expected] of Object.entries(VERDICTS)) {
  const folder = path.join(RESULTS, batch);
  test(`batch ${batch} gives the same numbers, order and verdicts`, { skip: !existsSync(folder) && "no raw files" }, async () => {
    const plan = await readPlan(batch);
    assert.deepEqual(planRuns(plan.seed, testsOf(plan), plan.rounds), plan.runs);
    const records: RunRecord[] = [];
    for (const name of readdirSync(folder).sort()) {
      const file = path.join(folder, name, "run.json");
      if (!existsSync(file)) continue;
      const record: RunRecord = JSON.parse(readFileSync(file, "utf8"));
      records.push(record);
      const read = (f: string) => readFileSync(path.join(folder, name, f), "utf8");
      const dropped = JSON.parse(read("k6-summary.json")).metrics?.dropped_iterations?.values?.count ?? 0;
      assert.deepEqual(JSON.parse(JSON.stringify(measure(parseRequests(read("k6.txt")), dropped, record.failureAt))), record.metrics, name);
      const laptop = read("laptop.jsonl").trim().split("\n").map((l) => JSON.parse(l));
      assert.deepEqual(noise(laptop, record.loadStartedAt!, record.loadStartedAt! + (record.loadSeconds ?? 90) * 1000), record.noisy, name);
    }
    assert.equal(records.length, 80);
    assert.deepEqual(Object.fromEntries(judgePlan(plan, records).map((r) => [r.setting, r.overall.verdict])), expected);
    assert.equal(toCsv(records), readFileSync(path.join(EVIDENCE, `${batch}.csv`), "utf8"));
  });
}
