// Decides the order of a verdict experiment. The same seed always gives the same order.
import { createHash } from "node:crypto";
import { BEAT_MS, type Failure } from "./failures.ts";
import type { RunRecord } from "./run.ts";
import { RULES } from "./verdict.ts";

export const VERDICT_FAILURES = ["gentle", "crash", "freeze", "stall"] as const satisfies Failure[];
export type VerdictFailure = (typeof VERDICT_FAILURES)[number];

/** Which settings are removed in which failure. */
export type Tests = Partial<Record<VerdictFailure, string[]>>;

export interface PlannedRun {
  position: number;
  round: number;
  failure: VerdictFailure;
  /** The failure's place in the beat: one second, or ten for a freeze. */
  momentMs: number;
  /** The removed setting, or null for a normal copy. */
  setting: string | null;
  /** The second normal copy of its round. Missing before rules version 3. */
  second?: true;
}

export interface Plan {
  batch: string;
  practice: boolean;
  seed: string;
  rulesVersion: number;
  rulesChecksum: string;
  /** Checksum of the runner, rules, load test, chart, config and images. */
  inputs: string;
  imageTag: string;
  settings: string[];
  /** Missing in Phase 3A, where every setting was tested with "gentle" and "crash". */
  tests?: Tests;
  /** The experiment stops as soon as this control setting is judged NEEDED. */
  stopIfNeeded?: string | null;
  rounds: number;
  runs: PlannedRun[];
  /** Missing before Phase 5A, where the only project was the sample shop. */
  project?: string;
  /** Rules version 3: the limit for each failure, calculated before the first run. */
  limits?: Partial<Record<VerdictFailure, number>>;
  /** Where each line was, for the website. */
  lines?: Record<string, string>;
}

export const testsOf = (plan: Pick<Plan, "tests" | "settings">): Tests => plan.tests ?? { gentle: plan.settings, crash: plan.settings };
/** The failure types of a plan, always in the same order. */
export const failuresOf = (plan: Pick<Plan, "tests" | "settings">): VerdictFailure[] => VERDICT_FAILURES.filter((f) => testsOf(plan)[f]);

/** How often an app's probes check, in milliseconds. The default is the sample shop's. */
export interface Beat { slowest: number; readiness: number }
export const SHOP_BEAT: Beat = { slowest: 10_000, readiness: 5000 };
export const beatOf = ({ readiness, liveness }: { readiness: { periodSeconds: number } | null; liveness: { periodSeconds: number } | null }): Beat => {
  const slowest = Math.max(readiness?.periodSeconds ?? 0, liveness?.periodSeconds ?? 0) * 1000 || SHOP_BEAT.slowest;
  return { slowest, readiness: (readiness?.periodSeconds ?? 0) * 1000 || slowest };
};

/**
 * Spreads the rounds over one beat. For a freeze, steps of 1.5 times the slowest probe's period
 * spread over the beats of both probes. They start at 250 ms, because exactly on a check a few
 * milliseconds would decide about a whole period.
 */
function momentOf(failure: VerdictFailure, i: number, rounds: number, beat: Beat): number {
  if (failure !== "freeze") return Math.round((i * BEAT_MS) / rounds);
  let moment = 250 + Math.round((i * 1.5 * beat.slowest) / rounds);
  const distance = () => Math.min(moment % beat.readiness, beat.readiness - (moment % beat.readiness));
  while (distance() < 250 && beat.readiness > 1000) moment += 250;
  return moment;
}

/** Random numbers from 0 to 1 that depend only on the seed. */
function randomFrom(seed: string): () => number {
  let counter = 0;
  return () => createHash("sha256").update(`${seed}:${counter++}`).digest().readUInt32BE(0) / 2 ** 32;
}

/** Fisher-Yates: every order is equally likely. */
function shuffled<T>(list: readonly T[], random: () => number): T[] {
  const result = [...list];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [result[i], result[j]] = [result[j]!, result[i]!];
  }
  return result;
}

const SECOND = "#second"; // No setting can have this name.

/** All rounds in random order, and the versions in random order inside each round. */
export function planRuns(seed: string, tests: Tests, rounds: number, { second = false, beat = SHOP_BEAT } = {}): PlannedRun[] {
  const random = randomFrom(seed);
  const all = VERDICT_FAILURES.filter((f) => tests[f]).flatMap((failure) =>
    Array.from({ length: rounds }, (_, i) => ({ round: i + 1, failure, momentMs: momentOf(failure, i, rounds, beat) })),
  );
  return shuffled(all, random)
    .flatMap((round) => shuffled<string | null>([null, ...(second ? [SECOND] : []), ...tests[round.failure]!], random)
      .map((setting) => (setting === SECOND ? { ...round, setting: null, second: true as const } : { ...round, setting })))
    .map((run, i) => ({ position: i + 1, ...run }));
}

export type Next = { attempt: number; repeat: boolean } | null;

/** What is still to do at one place of the plan, given its earlier attempts? */
export function nextAttempt(earlier: Pick<RunRecord, "status" | "interrupted">[]): Next {
  if (earlier.some((r) => r.status === "valid")) return null;
  // An interruption says nothing about the test, so it does not use up the one repeat.
  const bad = earlier.filter((r) => !r.interrupted).length;
  return bad >= 2 ? null : { attempt: earlier.length + 1, repeat: bad === 1 };
}

export const FULL_ROUNDS = RULES.rounds;
export const PRACTICE_ROUNDS = 2;
