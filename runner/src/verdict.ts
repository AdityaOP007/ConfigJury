// Turns numbers into verdicts, by VERDICT-RULES.md, -V2.md or -V3.md. It never sees the name
// of a setting, so it cannot treat one specially.
export type Verdict = "NEEDED" | "NO EFFECT FOUND" | "UNPROVEN";

export const RULES = {
  rounds: 10,
  /** Clearly worse, or no recovery, in at least this many rounds means NEEDED. */
  neededRounds: 9,
} as const;

export type RulesVersion = 1 | 2 | 3;
export const LATEST_RULES: RulesVersion = 3;

export interface Rules {
  version: RulesVersion;
  /** At least this many more affected requests than the normal copy is "clearly worse". */
  clearlyWorse: number;
}

/** Version 3: what is known about the app before the first run. */
export interface LimitInput {
  copies: number;
  graceSeconds: number;
  readiness: { periodSeconds: number; timeoutSeconds: number; failureThreshold: number } | null;
  liveness: { periodSeconds: number; timeoutSeconds: number; failureThreshold: number } | null;
}
export const REQUESTS_PER_SECOND = 20;

/** Version 3: four times the difference that two equal copies usually have by luck. */
export function limitFor(app: LimitInput, failure: string): number {
  if (failure === "stall") return 40; // Only the sample shop has it. The limit of version 2.
  const notices = (p: NonNullable<LimitInput["readiness"]>) => p.periodSeconds / 2 + p.periodSeconds * (p.failureThreshold - 1) + p.timeoutSeconds;
  let badSeconds = 0.5;
  if (failure === "freeze") {
    if (app.readiness) badSeconds = notices(app.readiness);
    else if (app.liveness) badSeconds = notices(app.liveness) + app.graceSeconds;
    else throw new Error("a freeze needs a probe");
  }
  const share = 1 / app.copies;
  const luck = Math.sqrt(2 * REQUESTS_PER_SECOND * badSeconds * share * (1 - share));
  return Math.max(10, Math.ceil((4 * luck) / 10) * 10);
}

/** In a freeze or a stall, chance decides which copy gets a request, so identical copies differ more. */
export function rulesFor(version: number, failure: string, limits?: Record<string, number>): Rules {
  if (version === 3) {
    const limit = limits?.[failure];
    if (!limit) throw new Error(`rules version 3 needs the calculated limit for "${failure}"`);
    return { version, clearlyWorse: limit };
  }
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
  /** Version 3. Affected requests of the second normal copy minus those of the first. Null: it is missing. */
  secondExtra?: number | null;
  /** Version 3. Did only one of the two normal copies recover? */
  secondDiffers?: boolean;
}

export interface Judgement {
  verdict: Verdict;
  reason: string;
  worse: number;
  present: number;
  tested: number;
  /** Version 2: rounds in which only the normal copy recovered. */
  lost?: number;
  /** Version 3: rounds in which the two normal copies differed too much. */
  tooNoisy?: number;
}

/** Version 3: the two normal copies are equal, so a big difference between them means that the test itself is unsteady. */
export const isTooNoisy = (round: Round, rules: Rules) => typeof round.secondExtra === "number" && (Math.abs(round.secondExtra) >= rules.clearlyWorse || round.secondDiffers === true);
export const isClearlyWorse = (round: Round, rules: Rules) => round.extra !== null && round.extra >= rules.clearlyWorse;

export function judgeFailure(rounds: Round[], rules: Rules): Judgement {
  if (rounds.length > RULES.rounds) throw new Error(`expected at most ${RULES.rounds} rounds, got ${rounds.length}`);
  const there = rounds.filter((r) => r.extra !== null && (rules.version !== 3 || typeof r.secondExtra === "number"));
  const worseRounds = there.filter((r) => isClearlyWorse(r, rules));
  const [present, worse, tested] = [there.length, worseRounds.length, there.filter((r) => r.tested).length];
  if (rules.version === 2) return judgeVersion2(there, worseRounds, { worse, present, tested });
  if (rules.version === 3) {
    const tooNoisy = there.filter((r) => isTooNoisy(r, rules)).length;
    const judgement = { ...judgeVersion2(there, worseRounds, { worse, present, tested }), tooNoisy };
    return tooNoisy === 0 ? judgement : { ...judgement, verdict: "UNPROVEN", reason: `the test was too noisy: the two normal copies clearly differed in ${tooNoisy} of ${RULES.rounds} rounds` };
  }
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
