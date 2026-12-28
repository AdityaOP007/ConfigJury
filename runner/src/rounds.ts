// Pairs every changed run with the normal run of its round, and judges the pairs.
import { failuresOf, mustRepeat, sameRound, testsOf, type Plan, type VerdictFailure } from "./plan.ts";
import type { RunRecord } from "./run.ts";
import { judgeFailure, judgeOverall, rulesFor, type Judgement, type Round, type Verdict } from "./verdict.ts";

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
  /** Were all expected copies ready at the end of the load? */
  normalRecovered: boolean | null;
  changedRecovered: boolean | null;
  /** Rules version 3: the second normal copy. */
  second?: number | null;
  secondRun?: string | null;
  secondRecovered?: boolean | null;
  secondNoisy?: boolean;
  /** Rules version 4: the noisy round that was replaced by this repeat. It is only shown. */
  original?: Pair;
}

/** Nobody may look for the rules that give the nicest answer. Version 4 was written after seeing older results. */
function checkVersion(plan: Plan, version: number): void {
  if (version !== plan.rulesVersion && (version >= 4 || plan.rulesVersion >= 4)) {
    throw new Error(`batch ${plan.batch} was made with rules version ${plan.rulesVersion}, so it is not judged by version ${version}: rules from version 4 on count only for batches that were started with them`);
  }
}

/** Limits for judging an old batch by version 3. They follow from the sample shop's chart. */
const SHOP_LIMITS = { gentle: 10, crash: 10, freeze: 40, stall: 40 };
export const limitsOf = (plan: Pick<Plan, "limits">) => plan.limits ?? SHOP_LIMITS;

export interface SettingResult {
  setting: string;
  /** Only the failures this setting was tested with. */
  failures: Partial<Record<VerdictFailure, { pairs: Pair[]; judgement: Judgement }>>;
  overall: { verdict: Verdict; reason: string };
}

export const affected = (r: RunRecord) => (r.metrics ? r.metrics.failed + r.metrics.slow : null);

/** Phase 3A did not store this directly, but it follows from its times. Its load lasted 90 seconds. */
export function recovered(r: RunRecord): boolean | null {
  if (r.recovered !== undefined) return r.recovered;
  if (!r.failureAt || !r.loadStartedAt) return null;
  return r.readyAgainSeconds !== null && r.failureAt + r.readyAgainSeconds * 1000 <= r.loadStartedAt + 90_000;
}

/** Without a probe, nothing shows whether it would have acted. Version 2 then looks at the normal copy only. */
function wasTested(setting: string, normal: RunRecord | undefined, changed: RunRecord | undefined, version: number): boolean {
  if (!normal || !changed) return false;
  const [a, b] = [normal.situations?.[setting], changed.situations?.[setting]];
  return a?.happened === true && (b?.happened === true || (version >= 2 && b?.unmeasurable === true));
}

export function pairRounds(plan: Plan, records: RunRecord[], setting: string, failure: VerdictFailure, version: number = plan.rulesVersion, standIn: string | null = null): Pair[] {
  checkVersion(plan, version);
  const findIn = (again: boolean) => (round: number, removed: string | null, second = false) =>
    records.find((r) => r.status === "valid" && Boolean(r.again) === again && r.round === round && r.failure === failure && r.setting === removed && Boolean(r.second) === second);
  return plan.runs
    .filter((r) => r.failure === failure && r.setting === setting)
    .sort((a, b) => a.round - b.round)
    .map((place) => {
      const repeated = mustRepeat(plan, sameRound(plan.runs, place), records);
      return { ...pairOf(place, findIn(repeated)), ...(version >= 4 && { repeated }), ...(repeated && { original: pairOf(place, findIn(false)) }) };
    });

  function pairOf({ round, momentMs }: { round: number; momentMs: number }, find: ReturnType<typeof findIn>): Pair {
    const [normal, changed] = [find(round, null), find(round, setting)];
    const both = [normal, changed].filter((r) => r !== undefined);
    const [a, b] = [normal && affected(normal), changed && affected(changed)];
    const [normalRecovered, changedRecovered] = [normal, changed].map((r) => (r ? recovered(r) : null)) as [boolean | null, boolean | null];
    // Old batches have no second normal copy. A copy without an unused line can stand in for it.
    const twin = version < 3 ? undefined : standIn ? find(round, standIn) : find(round, null, true);
    const [c, secondRecovered] = [twin && affected(twin), twin ? recovered(twin) : null];
    const third = version < 3 ? {} : {
      second: c ?? null, secondRun: twin?.id ?? null, secondRecovered, secondNoisy: (twin?.noisy ?? []).length > 0,
      secondExtra: typeof a === "number" && typeof c === "number" ? c - a : null,
      secondDiffers: normalRecovered !== null && secondRecovered !== null && normalRecovered !== secondRecovered,
    };
    return {
      ...third,
      normalRecovered, changedRecovered,
      lostRecovery: normalRecovered === true && changedRecovered !== null ? !changedRecovered : null,
      round, momentMs, normal: a ?? null, changed: b ?? null,
      extra: typeof a !== "number" || typeof b !== "number" ? null : version < 4 ? b - a : typeof c === "number" ? b - Math.max(a, c) : null,
      tested: wasTested(setting, normal, changed, version),
      noisy: both.some((r) => (r.noisy ?? []).length > 0),
      normalRun: normal?.id ?? null, changedRun: changed?.id ?? null,
      situation: changed?.situations?.[setting]?.evidence ?? "unknown",
    };
  }
}

/** Has this setting been judged NEEDED already, even if the batch is not finished? */
export const alreadyNeeded = (plan: Plan, records: RunRecord[], setting: string): boolean =>
  failuresOf(plan).filter((f) => testsOf(plan)[f]!.includes(setting)).some((f) =>
    judgeFailure(pairRounds(plan, records, setting, f), rulesFor(plan.rulesVersion, f, limitsOf(plan))).verdict === "NEEDED");

/** Another rules version can be given, to see whether it would change an old verdict. */
export function judgePlan(plan: Plan, records: RunRecord[], version: number = plan.rulesVersion, standIn: string | null = null): SettingResult[] {
  if (plan.practice) throw new Error("practice rounds are never used for a verdict");
  return plan.settings.map((setting) => {
    const failures = Object.fromEntries(failuresOf(plan).filter((f) => testsOf(plan)[f]!.includes(setting)).map((failure) => {
      const pairs = pairRounds(plan, records, setting, failure, version, standIn);
      return [failure, { pairs, judgement: judgeFailure(pairs, rulesFor(version, failure, limitsOf(plan))) }];
    })) as SettingResult["failures"];
    const overall = judgeOverall(Object.fromEntries(Object.entries(failures).map(([f, { judgement }]) => [f, judgement])));
    return { setting, failures, overall };
  });
}
