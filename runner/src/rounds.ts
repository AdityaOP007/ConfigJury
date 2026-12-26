// Pairs every changed run with the normal run of its round, and judges the pairs.
import { VERDICT_FAILURES, type Plan, type VerdictFailure } from "./plan.ts";
import type { RunRecord } from "./run.ts";
import { judgeFailure, judgeOverall, type Judgement, type Round, type Verdict } from "./verdict.ts";

export interface Pair extends Round {
  round: number;
  momentMs: number;
  /** Affected requests: failed or slow. */
  normal: number | null;
  changed: number | null;
  noisy: boolean;
  normalRun: string | null;
  changedRun: string | null;
  situation: string;
}

export interface SettingResult {
  setting: string;
  failures: Record<VerdictFailure, { pairs: Pair[]; judgement: Judgement }>;
  overall: { verdict: Verdict; reason: string };
}

export const affected = (r: RunRecord) => (r.metrics ? r.metrics.failed + r.metrics.slow : null);

export function pairRounds(plan: Plan, records: RunRecord[], setting: string, failure: VerdictFailure): Pair[] {
  const find = (round: number, removed: string | null) =>
    records.find((r) => r.status === "valid" && r.round === round && r.failure === failure && r.setting === removed);
  return plan.runs
    .filter((r) => r.failure === failure && r.setting === setting)
    .sort((a, b) => a.round - b.round)
    .map(({ round, momentMs }) => {
      const [normal, changed] = [find(round, null), find(round, setting)];
      const both = [normal, changed].filter((r) => r !== undefined);
      const [a, b] = [normal && affected(normal), changed && affected(changed)];
      return {
        round, momentMs, normal: a ?? null, changed: b ?? null,
        extra: typeof a === "number" && typeof b === "number" ? b - a : null,
        tested: both.length === 2 && both.every((r) => r.situations?.[setting]?.happened === true),
        noisy: both.some((r) => (r.noisy ?? []).length > 0),
        normalRun: normal?.id ?? null, changedRun: changed?.id ?? null,
        situation: changed?.situations?.[setting]?.evidence ?? "unknown",
      };
    });
}

export function judgePlan(plan: Plan, records: RunRecord[]): SettingResult[] {
  if (plan.practice) throw new Error("practice rounds are never used for a verdict");
  return plan.settings.map((setting) => {
    const failures = Object.fromEntries(VERDICT_FAILURES.map((failure) => {
      const pairs = pairRounds(plan, records, setting, failure);
      return [failure, { pairs, judgement: judgeFailure(pairs) }];
    })) as SettingResult["failures"];
    const overall = judgeOverall(Object.fromEntries(VERDICT_FAILURES.map((f) => [f, failures[f].judgement])));
    return { setting, failures, overall };
  });
}
