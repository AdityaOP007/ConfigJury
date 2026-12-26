import assert from "node:assert/strict";
import { test } from "node:test";
import { judgeFailure, judgeOverall, type Judgement, type Round, type Verdict } from "../src/verdict.ts";

const rounds = (count: number, extra: number | null, tested = true): Round[] => Array.from({ length: count }, () => ({ extra, tested }));
const verdict = (...parts: Round[][]) => judgeFailure(parts.flat()).verdict;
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
  assert.match(judgeFailure(rounds(9, 0)).reason, /1 rounds are missing/);
});
test("untested settings", () => {
  assert.equal(verdict(rounds(10, 0, false)), "UNPROVEN");
  assert.equal(verdict(rounds(9, 0), rounds(1, 0, false)), "UNPROVEN");
  assert.equal(verdict(rounds(10, 40, false)), "NEEDED", "a clear effect counts even if the situation was not measured");
});
test("too many rounds are refused", () => assert.throws(() => judgeFailure(rounds(11, 0))));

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
