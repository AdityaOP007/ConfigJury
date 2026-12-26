// Turns numbers into verdicts, by VERDICT-RULES.md or VERDICT-RULES-V2.md. It never sees the name
// of a setting, so it cannot treat one specially.
export type Verdict = "NEEDED" | "NO EFFECT FOUND" | "UNPROVEN";

export const RULES = {
  rounds: 10,
  /** Clearly worse, or no recovery, in at least this many rounds means NEEDED. */
  neededRounds: 9,
} as const;

export type RulesVersion = 1 | 2;
export const LATEST_RULES: RulesVersion = 2;

export interface Rules {
  version: RulesVersion;
  /** At least this many more affected requests than the normal copy is "clearly worse". */
  clearlyWorse: number;
}

/** In a freeze or a stall, chance decides which copy gets a request, so identical copies differ more. */
export function rulesFor(version: number, failure: string): Rules {
  if (version !== 1 && version !== 2) throw new Error(`unknown rules version ${version}`);
  const random = failure === "freeze" || failure === "stall";
  if (version === 1 && random) throw new Error("rules version 1 does not cover this failure");
  return { version, clearlyWorse: random ? 40 : 10 };
}

/** One round of one failure type: a changed copy compared with its normal copy. */
export interface Round {
  /** Affected requests of the changed copy minus those of the normal copy. Null: the round is missing. */
  extra: number | null;
  /** Did the situation in which the setting should matter happen in both copies? */
  tested: boolean;
  /** Version 2. Did only the normal copy recover? Null: unknown, or the normal copy did not recover either. */
  lostRecovery?: boolean | null;
}

export interface Judgement {
  verdict: Verdict;
  reason: string;
  worse: number;
  present: number;
  tested: number;
  /** Version 2: rounds in which only the normal copy recovered. */
  lost?: number;
}

export const isClearlyWorse = (round: Round, rules: Rules) => round.extra !== null && round.extra >= rules.clearlyWorse;

export function judgeFailure(rounds: Round[], rules: Rules): Judgement {
  if (rounds.length > RULES.rounds) throw new Error(`expected at most ${RULES.rounds} rounds, got ${rounds.length}`);
  const there = rounds.filter((r) => r.extra !== null);
  const worseRounds = there.filter((r) => isClearlyWorse(r, rules));
  const [present, worse, tested] = [there.length, worseRounds.length, there.filter((r) => r.tested).length];
  if (rules.version === 2) return judgeVersion2(there, worseRounds, { worse, present, tested });
  const give = (verdict: Verdict, reason: string): Judgement => ({ verdict, reason, worse, present, tested });

  const count = `clearly worse in ${worse} of ${RULES.rounds} rounds`;
  if (worse >= RULES.neededRounds) return give("NEEDED", count);
  const doubts = [
    ...(worse > 0 ? ["mixed results"] : []),
    ...(present < RULES.rounds ? [`${RULES.rounds - present} rounds are missing`] : []),
    ...(tested < present ? [`not really tested in ${present - tested} rounds`] : []),
  ];
  return doubts.length === 0 ? give("NO EFFECT FOUND", count) : give("UNPROVEN", `${count}; ${doubts.join("; ")}`);
}

function judgeVersion2(there: Round[], worseRounds: Round[], counts: Pick<Judgement, "worse" | "present" | "tested">): Judgement {
  const { worse, present, tested } = counts;
  const lostRounds = there.filter((r) => r.lostRecovery === true);
  const unknown = there.filter((r) => typeof r.lostRecovery !== "boolean").length;
  const lost = lostRounds.length;
  const give = (verdict: Verdict, reason: string): Judgement => ({ verdict, reason, ...counts, lost });

  const count = `clearly worse in ${worse} and no recovery in ${lost} of ${RULES.rounds} rounds`;
  const enough = (list: Round[]) => list.filter((r) => r.tested).length >= RULES.neededRounds;
  if (enough(worseRounds) || enough(lostRounds)) return give("NEEDED", count);
  const doubts = [
    ...(worse + lost > 0 ? ["mixed results"] : []),
    ...(present < RULES.rounds ? [`${RULES.rounds - present} rounds are missing`] : []),
    ...(tested < present ? [`not really tested in ${present - tested} rounds`] : []),
    ...(unknown > 0 ? [`recovery cannot be compared in ${unknown} rounds`] : []),
  ];
  return doubts.length === 0 ? give("NO EFFECT FOUND", count) : give("UNPROVEN", `${count}; ${doubts.join("; ")}`);
}

/** Combines the failure types into the overall verdict. */
export function judgeOverall(failures: Record<string, Judgement>): { verdict: Verdict; reason: string } {
  const all = Object.entries(failures);
  if (all.length === 0) throw new Error("there is nothing to judge");
  const reason = all.map(([failure, j]) => `${failure}: ${j.verdict}`).join("; ");
  if (all.some(([, j]) => j.verdict === "NEEDED")) return { verdict: "NEEDED", reason };
  if (all.every(([, j]) => j.verdict === "NO EFFECT FOUND")) return { verdict: "NO EFFECT FOUND", reason };
  return { verdict: "UNPROVEN", reason };
}
