// Every rule of VERDICT-RULES-V4.md, at its exact limits.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { noise } from "../src/measure.ts";
import { mustRepeat, nextPlace, placesOf, planRuns, sameRound, type Plan } from "../src/plan.ts";
import { waitForQuietDisk } from "../src/quiet.ts";
import { judgePlan, pairRounds } from "../src/rounds.ts";
import type { RunRecord } from "../src/run.ts";
import { judgeFailure, LATEST_RULES, rulesFor, type Round } from "../src/verdict.ts";
import { isFinished, toCsv, verdictReport } from "../src/verdict-report.ts";

const RULES4 = rulesFor(4, "crash", { crash: 10 });
/** `n` is the number of affected requests in the first normal, second normal and changed copy. */
const round = (first: number, second: number, changed: number, more: Partial<Round> = {}): Round =>
  ({ extra: changed - Math.max(first, second), secondExtra: second - first, tested: true, lostRecovery: false, secondDiffers: false, repeated: false, ...more });
const times = (count: number, ...numbers: Parameters<typeof round>) => Array.from({ length: count }, () => round(...numbers));
const judge = (...parts: Round[][]) => judgeFailure(parts.flat(), RULES4);
const verdict = (...parts: Round[][]) => judge(...parts).verdict;

test("the newest rules are version 4, and need the calculated limit", () => {
  assert.equal(LATEST_RULES, 4);
  assert.throws(() => rulesFor(4, "crash"), /limit/);
  assert.match(readFileSync(path.join(import.meta.dirname, "../VERDICT-RULES-V4.md"), "utf8"), /^Rules version: 4$/m);
});

test("rule 1: worse means the limit or more above BOTH normal copies", () => {
  assert.equal(verdict(times(10, 5, 5, 15)), "NEEDED");
  assert.equal(verdict(times(10, 5, 5, 14)), "NO EFFECT FOUND");
  assert.equal(judge(times(10, 0, 9, 19)).worse, 10); // 10 above the higher one.
  assert.equal(judge(times(10, 0, 9, 18)).worse, 0); // 18 above the first one, but only 9 above the higher one.
  assert.equal(judge(times(10, 9, 0, 19)).worse, 10); // Which of the two is the higher one does not matter.
  assert.equal(judge(times(10, 9, 0, 18)).worse, 0);
});

test("NEEDED without a bad round: 9 worse rounds are enough, 8 are not", () => {
  assert.equal(verdict(times(9, 0, 0, 10), times(1, 0, 0, 0)), "NEEDED");
  assert.equal(verdict(times(8, 0, 0, 500), times(2, 0, 0, 9)), "UNPROVEN");
  assert.equal(verdict(times(9, 0, 9, 19), times(1, 0, 9, 0)), "NEEDED"); // Without a bad round, three times the gap is not asked for.
});

test("rule 2: a bad round begins exactly at the limit, in either direction", () => {
  assert.equal(judge(times(10, 0, 9, 100)).badRounds, 0);
  assert.equal(judge(times(9, 0, 0, 100), times(1, 0, 10, 100)).badRounds, 1);
  assert.equal(judge(times(9, 0, 0, 100), times(1, 10, 0, 100)).badRounds, 1);
});

test("rule 3: one bad round is survived from exactly 3 times the biggest gap on", () => {
  assert.equal(verdict(times(9, 0, 0, 30), times(1, 0, 10, 0)), "NEEDED");
  assert.equal(verdict(times(9, 0, 0, 29), times(1, 0, 10, 0)), "UNPROVEN");
  assert.equal(verdict(times(8, 0, 0, 500), times(1, 0, 0, 29), times(1, 0, 10, 500)), "UNPROVEN"); // The smallest effect decides.
  assert.equal(verdict(times(9, 0, 0, 299), times(1, 0, 100, 0)), "UNPROVEN"); // The gap of the bad round counts.
  assert.equal(verdict(times(9, 0, 0, 300), times(1, 100, 0, 0)), "NEEDED");
  assert.match(judge(times(9, 0, 0, 30), times(1, 0, 10, 0)).reason, /differed in 1 round, by 10, but the other 9 were all clearly worse, and the smallest effect of the other 9 is 30, at least 3 times/);
});
test("rule 3: with one bad round, all 9 others must be worse, tested and there", () => {
  const bad = times(1, 0, 10, 500);
  assert.equal(verdict(times(9, 0, 0, 500), bad), "NEEDED");
  assert.equal(verdict(times(8, 0, 0, 500), times(1, 0, 0, 9), bad), "UNPROVEN");
  assert.equal(verdict(times(8, 0, 0, 500), [round(0, 0, 500, { tested: false })], bad), "UNPROVEN");
  assert.equal(verdict(times(8, 0, 0, 500), [round(0, 0, 500, { extra: null })], bad), "UNPROVEN");
  assert.equal(verdict(times(8, 0, 0, 500), bad), "UNPROVEN");
  assert.equal(verdict(times(9, 0, 0, 0, { lostRecovery: true }), bad), "UNPROVEN"); // A lost recovery cannot replace the effect.
});
test("rule 3: two bad rounds are UNPROVEN, however big the effect is", () => {
  assert.equal(verdict(times(8, 0, 0, 5000), times(2, 0, 10, 5000)), "UNPROVEN");
  assert.equal(verdict(times(10, 0, 10, 5000)), "UNPROVEN");
});

test("rule 4: NO EFFECT FOUND is exactly as strict as in version 3", () => {
  assert.equal(verdict(times(10, 0, 0, 9)), "NO EFFECT FOUND");
  assert.equal(verdict(times(9, 0, 0, 0), times(1, 0, 10, 0)), "UNPROVEN"); // One bad round is enough.
  assert.equal(verdict(times(9, 0, 0, 0), times(1, 0, 0, 10)), "UNPROVEN");
  assert.equal(verdict(times(9, 0, 0, 0), times(1, 0, 9, 10)), "UNPROVEN"); // Only 1 above the higher one, but 10 above the first.
  assert.equal(verdict(times(9, 0, 0, 0), times(1, 0, 9, 9)), "NO EFFECT FOUND");
  assert.equal(verdict(times(9, 0, 0, 0)), "UNPROVEN");
  assert.equal(verdict(times(9, 0, 0, 0), [round(0, 0, 0, { tested: false })]), "UNPROVEN");
  assert.equal(verdict(times(9, 0, 0, 0), [round(0, 0, 0, { lostRecovery: true })]), "UNPROVEN");
  assert.equal(verdict(times(9, 0, 0, 0), [round(0, 0, 0, { lostRecovery: null })]), "UNPROVEN");
});
test("rule 4: in 60,000 random tests, version 4 never says NO EFFECT FOUND where version 3 does not, and the other way round", () => {
  let seed = 1, same = 0;
  const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
  for (let i = 0; i < 60_000; i++) {
    const numbers = Array.from({ length: 10 }, () => [random(6), random(random(12) === 0 ? 14 : 6), random(random(12) === 0 ? 20 : 8)] as const);
    const four = verdict(numbers.map(([a, b, c]) => round(a, b, c)));
    const three = judgeFailure(numbers.map(([a, b, c]) => round(a, b, c, { extra: c - a })), rulesFor(3, "crash", { crash: 10 })).verdict;
    assert.equal(four === "NO EFFECT FOUND", three === "NO EFFECT FOUND", JSON.stringify(numbers));
    if (four === "NO EFFECT FOUND") same++;
  }
  assert.ok(same > 5000 && same < 55_000, String(same)); // Both answers really came up.
});

test("as in version 3: 9 lost recoveries are NEEDED, 8 are not, and normal copies that disagree about it give no verdict", () => {
  assert.equal(verdict(times(9, 0, 0, 0, { lostRecovery: true }), times(1, 0, 0, 0)), "NEEDED");
  assert.equal(verdict(times(8, 0, 0, 0, { lostRecovery: true }), times(2, 0, 0, 0)), "UNPROVEN");
  assert.equal(verdict(times(9, 0, 0, 500), [round(0, 0, 500, { secondDiffers: true })]), "UNPROVEN");
});

test("rule 6: 3 repeated rounds are allowed, 4 are not, whatever the rounds show", () => {
  const repeated = (n: number, changed: number) => [times(n, 0, 0, changed, { repeated: true }), times(10 - n, 0, 0, changed)];
  assert.equal(verdict(...repeated(3, 500)), "NEEDED");
  assert.equal(verdict(...repeated(4, 500)), "UNPROVEN");
  assert.equal(verdict(...repeated(3, 0)), "NO EFFECT FOUND");
  assert.equal(verdict(...repeated(4, 0)), "UNPROVEN");
  // A repeated round that is missing in the end still counts as repeated.
  assert.equal(verdict(times(9, 0, 0, 500, {}).map((r, i) => (i < 3 ? { ...r, repeated: true } : r)), [round(0, 0, 0, { extra: null, repeated: true })]), "UNPROVEN");
});

test("rule 5: crash moments are 50, 150 ... 950 ms, and nothing else moves", () => {
  const moments = (failure: "crash" | "gentle" | "stall" | "freeze", rules: number) => [...new Set(planRuns("s", { [failure]: ["x"] }, 10, { rules }).map((r) => r.momentMs))].sort((a, b) => a - b);
  assert.deepEqual(moments("crash", 4), [50, 150, 250, 350, 450, 550, 650, 750, 850, 950]);
  assert.deepEqual(moments("crash", 3), [0, 100, 200, 300, 400, 500, 600, 700, 800, 900]);
  for (const failure of ["gentle", "stall", "freeze"] as const) assert.deepEqual(moments(failure, 4), moments(failure, 3));
  // Only the moments differ: the same seed still gives the same order.
  const order = (rules: number) => planRuns("s", { crash: ["x"] }, 10, { second: true, rules }).map(({ momentMs: _, ...rest }) => rest);
  assert.deepEqual(order(4), order(3));
});

// ---- Repeating a noisy round ----
const makePlan = (more: Partial<Plan> = {}): Plan => ({
  batch: "b", practice: false, seed: "s", rulesVersion: 4, rulesChecksum: "", inputs: "", imageTag: "", settings: ["line"], tests: { crash: ["line"] }, limits: { crash: 10 }, rounds: 10,
  runs: planRuns("s", { crash: ["line"] }, 10, { second: true, rules: 4 }), ...more });
const NOISY = ["programs waited 100 ms or more for the disk in 1 of the seconds"];
type Change = (r: RunRecord) => void;
const record = (place: { run: Plan["runs"][number]; again: boolean }, change: Change): RunRecord => {
  const r = { ...place.run, ...(place.again && { again: true }), id: `b/${place.run.position}${place.again ? "-again" : ""}`, batch: "b", status: "valid", reasons: [], noisy: [], recovered: true, inputs: "i", startedAt: "now",
    attempt: 1, metrics: { failed: place.run.setting ? 80 : 2, slow: 0, dropped: 0 }, situations: { line: { happened: true, evidence: "e" } } } as unknown as RunRecord;
  change(r);
  return r;
};
/** Runs a plan in the order in which the real loop does. */
function play(plan: Plan, change: Change = () => {}): RunRecord[] {
  const records: RunRecord[] = [];
  for (let p = nextPlace(plan, records); p; p = nextPlace(plan, records)) {
    records.push(record(p, change));
    assert.ok(records.length < 200, "it never ends");
  }
  return records;
}
const noisyIn = (...rounds: number[]): Change => (r) => { if (!r.again && rounds.includes(r.round!) && r.setting) r.noisy = NOISY; };

test("a noisy round is repeated right after its three runs, once, in the same order and at the same moment", () => {
  const plan = makePlan();
  assert.equal(play(plan).length, 30);
  const records = play(plan, noisyIn(4));
  assert.equal(records.length, 33);
  const start = records.findIndex((r) => r.round === 4);
  const [before, after] = [records.slice(start, start + 3), records.slice(start + 3, start + 6)];
  const what = (r: RunRecord) => [r.position, r.round, r.setting, r.second, (r as unknown as { momentMs: number }).momentMs];
  assert.deepEqual(after.map(what), before.map(what));
  assert.ok(before.every((r) => !r.again) && after.every((r) => r.again));
});
test("any of the three runs is enough, and a repeat that is noisy again is not repeated", () => {
  const plan = makePlan();
  for (const which of [(r: RunRecord) => r.setting !== null, (r: RunRecord) => r.setting === null && !r.second, (r: RunRecord) => r.second === true])
    assert.equal(play(plan, (r) => { if (r.round === 4 && which(r)) r.noisy = NOISY; }).length, 33);
});
test("only the noisy mark decides: strange results alone repeat nothing", () => {
  assert.equal(play(makePlan(), (r) => { r.metrics!.failed = r.second ? 900 : r.position * 7; r.recovered = r.position % 2 === 0; }).length, 30);
});
test("the noisy mark itself is made from times, disk and CPU, and from nothing else", () => {
  const used = new Set<string>();
  const sample = (values: Record<string, number>) => new Proxy(values, { get: (all, key: string) => { used.add(key); return all[key]; } });
  const at = (s: number, disk: number, idle: number) => sample({ t: s * 1000, waitDiskUs: disk, cpuTotal: s * 100, cpuIdle: idle });
  assert.deepEqual(noise([at(0, 0, 0), at(1, 99_999, 100), at(2, 199_998, 120)], 0, 5000), []);
  assert.deepEqual(noise([at(0, 0, 0), at(1, 100_000, 100)], 0, 5000), NOISY);
  assert.equal(noise([at(0, 0, 0), at(1, 0, 19)], 0, 5000).length, 1); // 81% busy.
  assert.deepEqual([...used].sort(), ["cpuIdle", "cpuTotal", "t", "waitDiskUs"]);
});
test("a quick look, a practice and older rules repeat nothing", () => {
  assert.equal(play(makePlan({ practice: true }), noisyIn(4)).length, 30);
  assert.equal(play(makePlan({ rulesVersion: 3 }), noisyIn(4)).length, 30);
});
test("the repeat is used whatever it shows, and the original is kept and shown", () => {
  const plan = makePlan();
  // The original of round 4 is fine. Its repeat is a bad round.
  const records = play(plan, (r) => { noisyIn(4)(r); if (r.round === 4 && r.again && r.second) r.metrics!.failed = 80; });
  const pairs = pairRounds(plan, records, "line", "crash");
  const four = pairs.find((p) => p.round === 4)!;
  assert.deepEqual([four.second, four.extra, four.repeated, four.original!.second, four.original!.extra], [80, 0, true, 2, 78]);
  assert.equal(pairs.filter((p) => p.original).length, 1);
  const [result] = judgePlan(plan, records);
  assert.deepEqual([result!.overall.verdict, result!.failures.crash!.judgement.badRounds, result!.failures.crash!.judgement.repeats], ["UNPROVEN", 1, 1]); // 78 is no 3 x 78.
  assert.match(verdictReport(plan, records), /\| 4, original \|.*\n\| 4, repeat \|/);
  assert.match(verdictReport(plan, records), /Repeated: 1 \(round 4\)/);
  assert.equal(toCsv(records).trim().split("\n").length, 34);
  // The other way round: a bad original does no harm when it is replaced.
  assert.equal(judgePlan(plan, play(plan, (r) => { noisyIn(4)(r); if (r.round === 4 && !r.again && r.second) r.metrics!.failed = 80; }))[0]!.overall.verdict, "NEEDED");
});
test("a repeat without a usable run makes the round missing. The original is not used instead", () => {
  const plan = makePlan();
  const records = play(plan, (r) => { noisyIn(4)(r); if (r.round === 4 && r.again && r.setting) r.status = "invalid"; });
  assert.equal(records.length, 34); // An invalid run is still tried twice.
  assert.equal(pairRounds(plan, records, "line", "crash").find((p) => p.round === 4)!.extra, null);
  assert.equal(judgePlan(plan, records)[0]!.failures.crash!.judgement.present, 9);
});
test("an invalid run that is noisy repeats nothing, because it does not count", () => {
  const plan = makePlan();
  const records: RunRecord[] = [];
  for (let p = nextPlace(plan, records), first = true; p; p = nextPlace(plan, records), first = false) records.push(record(p, (r) => { if (first) { r.status = "invalid"; r.noisy = NOISY; } }));
  assert.equal(records.length, 31);
});
test("3 repeated rounds give a verdict and 4 do not, and all of them are done", () => {
  const plan = makePlan();
  const [three, four] = [play(plan, noisyIn(1, 5, 9)), play(plan, noisyIn(1, 5, 9, 10))];
  assert.deepEqual([three.length, judgePlan(plan, three)[0]!.overall.verdict], [39, "NEEDED"]);
  assert.deepEqual([four.length, judgePlan(plan, four)[0]!.overall.verdict], [42, "UNPROVEN"]);
});
test("an interrupted batch goes on at the right place, also inside a repeat", () => {
  const plan = makePlan(), all = play(plan, noisyIn(4, 7));
  for (let done = 0; done < all.length; done++) {
    const next = nextPlace(plan, all.slice(0, done))!;
    assert.deepEqual([next.run.position, next.again], [all[done]!.position, Boolean(all[done]!.again)]);
    assert.equal(isFinished(plan, all.slice(0, done)), false);
  }
  assert.equal(isFinished(plan, all), true);
  assert.equal(placesOf(plan, all).length, 36);
  assert.equal(mustRepeat(plan, sameRound(plan.runs, plan.runs.find((r) => r.round === 4)!), all.filter((r) => r.round !== 4)), false);
});

test("version 4 never judges an older batch, and its own batches are judged by nothing else", () => {
  for (const old of [1, 2, 3]) {
    const plan = makePlan({ rulesVersion: old }), records = play(plan);
    assert.throws(() => judgePlan(plan, records, 4), /not judged by version 4/);
    assert.throws(() => verdictReport(plan, records, 4), /not judged by version 4/);
    assert.throws(() => pairRounds(plan, records, "line", "crash", 4), /not judged by version 4/);
    assert.throws(() => judgePlan(makePlan(), records, old), new RegExp(`not judged by version ${old}`));
  }
});

// ---- Rule 7: a quiet disk ----
/** One value per second: how many ms programs waited for the disk. After the list, the last value goes on. */
const disk = (...seconds: number[]) => {
  let s = 0, total = 0;
  return { read: async () => ({ t: s * 1000, waitDiskUs: total * 1000 }), pause: async () => { total += seconds[Math.min(s, seconds.length - 1)]!; s++; } };
};
test("rule 7: ten quiet seconds in a row are needed, and the wait ends after 2 minutes", async () => {
  assert.deepEqual(await waitForQuietDisk(disk(0)), { seconds: 10, quiet: true });
  assert.deepEqual(await waitForQuietDisk(disk(99)), { seconds: 10, quiet: true });
  assert.deepEqual(await waitForQuietDisk(disk(100)), { seconds: 120, quiet: false });
  assert.deepEqual(await waitForQuietDisk(disk(0, 0, 0, 0, 0, 0, 0, 0, 0, 100, 0)), { seconds: 20, quiet: true }); // Nine are not enough.
  assert.deepEqual(await waitForQuietDisk(disk(...Array(110).fill(500), 0)), { seconds: 120, quiet: true });
  assert.deepEqual(await waitForQuietDisk(disk(...Array(111).fill(500), 0)), { seconds: 120, quiet: false });
});
test("rule 7: Ctrl+C ends the wait", async () => {
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 30);
  const started = Date.now();
  await waitForQuietDisk({ signal: stop.signal });
  assert.ok(Date.now() - started < 900);
});
