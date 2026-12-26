// Turns numbers into verdicts, by the rules in VERDICT-RULES.md. It never sees the name
// of a setting, so it cannot treat one specially.
export type Verdict = "NEEDED" | "NO EFFECT FOUND" | "UNPROVEN";

export const RULES = {
  /** At least this many more affected requests than the normal copy is "clearly worse". */
  clearlyWorse: 10,
  rounds: 10,
  /** Clearly worse in at least this many rounds means NEEDED. */
  neededRounds: 9,
} as const;

/** One round of one failure type: a changed copy compared with its normal copy. */
export interface Round {
  /** Affected requests of the changed copy minus those of the normal copy. Null: the round is missing. */
  extra: number | null;
  /** Did the situation in which the setting should matter happen in both copies? */
  tested: boolean;
}

export interface Judgement {
  verdict: Verdict;
  reason: string;
  worse: number;
  present: number;
  tested: number;
}

export const isClearlyWorse = (round: Round) => round.extra !== null && round.extra >= RULES.clearlyWorse;

export function judgeFailure(rounds: Round[]): Judgement {
  if (rounds.length > RULES.rounds) throw new Error(`expected at most ${RULES.rounds} rounds, got ${rounds.length}`);
  const there = rounds.filter((r) => r.extra !== null);
  const [present, worse, tested] = [there.length, there.filter(isClearlyWorse).length, there.filter((r) => r.tested).length];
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

/** Combines the failure types into the overall verdict. */
export function judgeOverall(failures: Record<string, Judgement>): { verdict: Verdict; reason: string } {
  const all = Object.entries(failures);
  if (all.length === 0) throw new Error("there is nothing to judge");
  const reason = all.map(([failure, j]) => `${failure}: ${j.verdict}`).join("; ");
  if (all.some(([, j]) => j.verdict === "NEEDED")) return { verdict: "NEEDED", reason };
  if (all.every(([, j]) => j.verdict === "NO EFFECT FOUND")) return { verdict: "NO EFFECT FOUND", reason };
  return { verdict: "UNPROVEN", reason };
}
