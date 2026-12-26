// What the API sends. The website uses the same types, live and in demo mode.
export type Verdict = "NEEDED" | "NO EFFECT FOUND" | "UNPROVEN";
/** A verdict is saved per batch. If the batches do not agree, no verdict is chosen. */
export type Shown = Verdict | "BATCHES DISAGREE";
export type Failure = "gentle" | "crash" | "freeze" | "stall";

/** A fact that is not in the results database, with the file it comes from. */
export interface Sourced { text: string; source: string }

export interface SettingSummary {
  name: string;
  /** The name of the line in the settings file. */
  key: string;
  firstLine: number;
  lastLine: number;
  verdict: Shown;
  summary: string;
  control: boolean;
}

export interface SettingsAnswer {
  file: { path: string; lines: string[]; sameAsTested: boolean };
  settings: SettingSummary[];
  testedFrom: string;
  testedTo: string;
}

export interface RunSide {
  run: string;
  affected: number;
  readyAgainSeconds: number | null;
  /** null: this was not measured by the rules of that batch. */
  recovered: boolean | null;
  noisy: string | null;
  slipped: string | null;
}

export interface Round {
  round: number;
  momentMs: number;
  extra: number;
  tested: boolean;
  normal: RunSide;
  changed: RunSide;
}

export interface TestInBatch {
  batch: string;
  verdict: Verdict;
  reason: string;
  /** Rounds in which the setting was really tested, as saved with the verdict. */
  tested: number;
  worse: number;
  /** null: rules version 1 did not look at recovery. */
  lostRecovery: number | null;
  proofExample: string;
  rounds: Round[];
}

export interface FailureTest {
  failure: Failure;
  verdict: Shown;
  title: string;
  whatHappened: string;
  proof: string;
  limit: number;
  limitSource: string;
  batches: TestInBatch[];
}

export interface SavedOverall {
  batch: string;
  phase: string;
  report: string;
  startedAt: string;
  rulesVersion: number;
  verdict: Verdict;
  failures: { failure: Failure; verdict: Verdict; reason: string }[];
}

export interface SettingAnswer extends SettingSummary {
  removed: string[];
  explanation: string;
  /** Only for settings that no verdict run removed. */
  untested: Sourced | null;
  overall: SavedOverall[];
  tests: FailureTest[];
  notShown: string[];
}

export interface BatchSummary {
  id: string;
  /** "verdict" batches are the only ones behind a verdict. */
  kind: "verdict" | "practice" | "other";
  phase: string | null;
  startedAt: string;
  seed: string | null;
  rulesVersion: number | null;
  rulesChecksum: string | null;
  testChecksum: string | null;
  planned: number | null;
  runs: number;
  valid: number;
  noisy: number;
  slipped: number | null;
  markersSurvived: number;
}
export interface BatchesAnswer { batches: BatchSummary[] }

export interface RunAnswer {
  id: string;
  batch: string;
  position: number;
  round: number | null;
  failure: string;
  removedSetting: string | null;
  status: string;
  reason: string | null;
  noisy: string | null;
  slipped: string | null;
  startedAt: string;
  finishedAt: string | null;
  plannedMomentMs: number | null;
  actualMomentMs: number | null;
  requests: number | null;
  failed: number | null;
  slow: number | null;
  p50Ms: number | null;
  p95Ms: number | null;
  maxMs: number | null;
  readyAgainSeconds: number | null;
  recovered: boolean | null;
  markerSurvived: boolean | null;
  usage: { setting: string; used: string; evidence: string }[];
}

export type ErrorCode = "database_off" | "not_set_up" | "not_found" | "bad_input" | "internal";
export interface ErrorAnswer { error: ErrorCode; message: string }
