// Decides the order of a verdict experiment. The same seed always gives the same order.
import { createHash } from "node:crypto";
import type { Failure } from "./failures.ts";
import type { RunRecord } from "./run.ts";
import { RULES } from "./verdict.ts";

export const VERDICT_FAILURES = ["gentle", "crash"] as const satisfies Failure[];
export type VerdictFailure = (typeof VERDICT_FAILURES)[number];

export interface PlannedRun {
  position: number;
  round: number;
  failure: VerdictFailure;
  /** The failure's place in the one-second beat. */
  momentMs: number;
  /** The removed setting, or null for the normal copy. */
  setting: string | null;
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
  rounds: number;
  runs: PlannedRun[];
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

/** All rounds in random order, and the versions in random order inside each round. */
export function planRuns(seed: string, settings: string[], rounds: number): PlannedRun[] {
  const random = randomFrom(seed);
  const all = VERDICT_FAILURES.flatMap((failure) =>
    Array.from({ length: rounds }, (_, i) => ({ round: i + 1, failure, momentMs: Math.round((i * 1000) / rounds) })),
  );
  return shuffled(all, random)
    .flatMap((round) => shuffled([null, ...settings], random).map((setting) => ({ ...round, setting })))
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
