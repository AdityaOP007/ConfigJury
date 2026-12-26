import assert from "node:assert/strict";
import { test } from "node:test";
import { judgeFailure, judgeOverall, rulesFor, type Judgement, type Round, type Verdict } from "../src/verdict.ts";

const rounds = (count: number, extra: number | null, tested = true): Round[] => Array.from({ length: count }, () => ({ extra, tested }));
const verdict = (...parts: Round[][]) => judgeFailure(parts.flat(), rulesFor(1, "crash")).verdict;
const overall = (...verdicts: Verdict[]) =>
  judgeOverall(Object.fromEntries(verdicts.map((v, i) => [`type ${i}`, { verdict: v } as Judgement]))).verdict;

test("NEEDED: clearly worse in every round", () => assert.equal(verdict(rounds(10, 40)), "NEEDED"));
test("NO EFFECT FOUND: tested and never clearly worse", () => assert.equal(verdict(rounds(10, 0)), "NO EFFECT FOUND"));
test("UNPROVEN: mixed results", () => assert.equal(verdict(rounds(5, 40), rounds(5, 0)), "UNPROVEN"));

test("exactly 10 more is clearly worse, 9 more is not", () => {
  assert.equal(verdict(rounds(10, 10)), "NEEDED");
  assert.equal(verdict(rounds(10, 9)), "NO EFFECT FOUND");
});
test("9 worse rounds are enough, 8 are not, and 1 already prevents NO EFFECT FOUND", () => {
  assert.equal(verdict(rounds(9, 10), rounds(1, 0)), "NEEDED");
  assert.equal(verdict(rounds(8, 500), rounds(2, 9)), "UNPROVEN");
  assert.equal(verdict(rounds(1, 10), rounds(9, 0)), "UNPROVEN");
});
test("a copy that did better than normal is not clearly worse", () => assert.equal(verdict(rounds(10, -50)), "NO EFFECT FOUND"));

test("missing rounds", () => {
  assert.equal(verdict(rounds(9, 40), rounds(1, null)), "NEEDED");
  assert.equal(verdict(rounds(8, 40), rounds(2, null)), "UNPROVEN");
  assert.equal(verdict(rounds(9, 0), rounds(1, null)), "UNPROVEN");
  assert.equal(verdict(rounds(9, 0)), "UNPROVEN", "a round that is not listed is missing too");
  assert.equal(verdict([]), "UNPROVEN");
  assert.match(judgeFailure(rounds(9, 0), rulesFor(1, "crash")).reason, /1 rounds are missing/);
});
test("untested settings", () => {
  assert.equal(verdict(rounds(10, 0, false)), "UNPROVEN");
  assert.equal(verdict(rounds(9, 0), rounds(1, 0, false)), "UNPROVEN");
  assert.equal(verdict(rounds(10, 40, false)), "NEEDED", "a clear effect counts even if the situation was not measured");
});
test("too many rounds are refused", () => assert.throws(() => judgeFailure(rounds(11, 0), rulesFor(1, "crash"))));

test("overall: one NEEDED is enough", () => {
  assert.equal(overall("NEEDED", "UNPROVEN"), "NEEDED");
  assert.equal(overall("NO EFFECT FOUND", "NEEDED"), "NEEDED");
});
test("overall: NO EFFECT FOUND needs every failure type", () => {
  assert.equal(overall("NO EFFECT FOUND", "NO EFFECT FOUND"), "NO EFFECT FOUND");
  assert.equal(overall("NO EFFECT FOUND", "UNPROVEN"), "UNPROVEN");
  assert.equal(overall("UNPROVEN", "UNPROVEN"), "UNPROVEN");
  assert.throws(() => judgeOverall({}));
});

// ---- Version 2 ----
type Given = { extra?: number | null; tested?: boolean; lost?: boolean | null };
const v2 = (count: number, { extra = 0, tested = true, lost = false }: Given = {}): Round[] =>
  Array.from({ length: count }, () => ({ extra, tested, lostRecovery: lost }));
const verdict2 = (failure: string, ...parts: Round[][]) => judgeFailure(parts.flat(), rulesFor(2, failure)).verdict;

test("version 2: the limit is 40 for freeze and stall, and still 10 for the old failures", () => {
  for (const [failure, limit] of [["gentle", 10], ["crash", 10], ["freeze", 40], ["stall", 40]] as const) {
    assert.equal(verdict2(failure, v2(10, { extra: limit })), "NEEDED");
    assert.equal(verdict2(failure, v2(10, { extra: limit - 1 })), "NO EFFECT FOUND");
  }
  assert.throws(() => rulesFor(1, "freeze"));
  assert.throws(() => rulesFor(3, "crash"));
});
test("version 2: lost recovery alone means NEEDED, from 9 rounds", () => {
  assert.equal(verdict2("freeze", v2(10, { lost: true })), "NEEDED");
  assert.equal(verdict2("freeze", v2(9, { lost: true }), v2(1)), "NEEDED");
  assert.equal(verdict2("freeze", v2(8, { lost: true }), v2(2)), "UNPROVEN");
  assert.equal(verdict2("freeze", v2(1, { lost: true }), v2(9)), "UNPROVEN");
});
test("version 2: the two measures are not added together", () =>
  assert.equal(verdict2("freeze", v2(5, { lost: true }), v2(5, { extra: 100 })), "UNPROVEN"));
test("version 2: untested rounds never count for NEEDED", () => {
  assert.equal(verdict2("freeze", v2(10, { extra: 500, lost: true, tested: false })), "UNPROVEN");
  assert.equal(verdict2("freeze", v2(8, { extra: 500 }), v2(2, { extra: 500, tested: false })), "UNPROVEN");
});
test("version 2: NO EFFECT FOUND needs a comparable recovery in every round", () => {
  assert.equal(verdict2("freeze", v2(9), v2(1, { lost: null })), "UNPROVEN");
  assert.equal(verdict2("freeze", v2(9)), "UNPROVEN");
  assert.equal(verdict2("freeze", v2(9), v2(1, { extra: null })), "UNPROVEN");
});
