// What the API sends. The website uses the same types, live and in demo mode.
export type Verdict = "NEEDED" | "NO EFFECT FOUND" | "UNPROVEN";
/** A verdict is saved per batch. If the batches do not agree, no verdict is chosen. */
export type Shown = Verdict | "BATCHES DISAGREE";
export type Failure = "gentle" | "crash" | "freeze" | "stall";

/** A fact that is not in the results database, with the file it comes from. */
export interface Sourced { text: string; source: string }

/** Is a verdict still about the app of today, and judged by the rules of today? */
export interface Freshness {
  /** Everything that changed since the test, in words, also the rules. Only an empty list means that the verdict is up to date. */
  outdated: string[];
  /** Set if nothing but the rules is newer: the version that judged the test. It only decides how the page says it. */
  earlierRules: number | null;
}

export interface SettingSummary extends Freshness {
  name: string;
  /** The name of the line in the settings file. */
  key: string;
  firstLine: number;
  lastLine: number;
  verdict: Shown;
  summary: string;
  control: boolean;
  /** Failures in which a later test disagrees with the verdict. */
  laterDiffers?: Failure[];
  /** The verdicts of later tests that are up to date, the newest for each failure. */
  current?: { failure: Failure; verdict: Verdict }[];
  /** The line was removed from the settings file since the tests. */
  gone: boolean;
}

export interface SettingsAnswer {
  file: { path: string; lines: string[]; sameAsTested: boolean };
  settings: SettingSummary[];
  testedFrom: string;
  testedTo: string;
  /** Only in the demo: the day of the newest saved test of any project. */
  savedTo?: string;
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

/** The second normal copy of a round, from rules version 3 on. */
export interface SecondCopy { run: string; affected: number; extra: number; noisy: boolean }

export interface Round {
  round: number;
  momentMs: number;
  extra: number;
  tested: boolean;
  normal: RunSide;
  changed: RunSide;
  second?: SecondCopy;
  /** Rules version 4: the noisy round that this repeat replaced. It is only shown. */
  original?: Round;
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
  /** Rules version 4: rounds in which the two normal copies clearly differed, and rounds that were repeated. */
  badRounds?: number;
  repeats?: number;
  /** Rounds in which the two normal copies clearly differed. One is enough for Unproven. */
  tooNoisy?: number;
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

export interface SavedOverall extends Freshness {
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
  /** Full tests that were made after the original batches. */
  later?: LaterTest[];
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
  /** Rules version 4: its round was noisy and was done again, so this run is only shown. */
  replaced: boolean;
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

export interface ProjectSummary { name: string; title: string; checkedAt: string | null }
/** One full test, from the website or from the terminal. */
export interface ProjectTest extends Freshness { batch: string; test: number | null; startedAt: string; setting: string; key: string; failure: Failure; verdict: Verdict; reason: string; rulesVersion: number }
export interface ProjectAnswer extends ProjectSummary {
  problem: Problem | null;
  chart: string;
  copies: number | null;
  lines: { name: string; key: string; fromFinalYaml: boolean; failures: Failure[]; gone: boolean }[];
  tests: ProjectTest[];
}
export interface ProjectResult extends ProjectTest { result: FailureTest }

export type ErrorCode = "database_off" | "not_set_up" | "not_found" | "bad_input" | "internal" | "not_from_here" | "queue_full" | "already_over" | "not_possible";
export interface ErrorAnswer { error: ErrorCode; message: string }

// ---- Tests that are started from the website. The demo has none of this. ----
export type TestKind = "quick" | "full";
export type TestState = "waiting" | "running" | "finished" | "cancelled" | "interrupted" | "failed";
export type ProblemCode =
  | "docker_off" | "cluster_missing" | "cluster_off" | "cluster_not_ready" | "inotify_low" | "disk_full"
  | "other_runner" | "paused" | "cleaning_waits" | "code_changed" | "cannot_stay_awake" | "runner_error" | "not_allowed"
  | "not_checked" | "values_missing" | "project_broken";
/** Something the user should know, and the command that solves it. */
export interface Problem { text: string; command: string | null }

export interface Choice {
  setting: string;
  key: string;
  control: boolean;
  failures: { failure: Failure; title: string; whatHappens: string; quickSeconds: number; fullSeconds: number }[];
  /** Why this line cannot be tested, or null. */
  cannotStart: string | null;
}

export interface TestSummary extends Freshness {
  id: number;
  project: string;
  projectTitle: string;
  kind: TestKind;
  setting: string;
  key: string;
  failure: Failure;
  state: TestState;
  /** A cancel was asked for, but the runner is still cleaning up. */
  cancelling: boolean;
  problem: Problem | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  estimatedSeconds: number;
  /** Made while the website was being built. */
  development: boolean;
  /** Only for a finished full test, exactly as saved. */
  verdict: Verdict | null;
}
/** The history of one project, and everything that is open, because all projects share one queue. */
export interface TestsAnswer { project: ProjectSummary; problem: Problem | null; choices: Choice[]; tests: TestSummary[]; workerOn: boolean; maxOpen: number }

/** One of the two copies in one round, as far as it is known. */
export interface LiveSide { run: string; affected: number; noisy: boolean }
/** `again`: the round was noisy, and this is its repeat. */
export interface LiveRound { round: number; momentMs: number; normal: LiveSide | null; changed: LiveSide | null; second: LiveSide | null; extra: number | null; again: boolean }
export interface TestAnswer extends TestSummary {
  /** The server's clock, so that the page can count seconds. */
  now: string;
  workerOn: boolean;
  onBattery: boolean;
  /** How many tests come before this one. */
  ahead: number;
  batch: string | null;
  seed: string | null;
  rulesVersion: number | null;
  runsPlanned: number;
  runsDone: number;
  secondsLeft: number | null;
  current: { runNumber: number; roundNumber: number; withLine: boolean; second: boolean; again: boolean; repeatedRound: boolean; step: "install" | "load" | "failure" | "cleanup"; stepStartedAt: string } | null;
  rounds: LiveRound[];
  /** Runs that do not count, and why. They were repeated once. */
  unusable: { run: string; reason: string }[];
  /** Only for a finished full test. */
  result: FailureTest | null;
  /** The verdict of the original batches for the same failure. It is never replaced. */
  original: Shown | null;
  /** Was the code of the test the same as in the original batches? */
  sameCode: boolean | null;
}

/** A full test from the website or the terminal, shown beside the original verdict. */
export interface LaterTest extends Freshness {
  /** null: it was started in a terminal. */
  id: number | null; batch: string; startedAt: string; failure: Failure; verdict: Verdict; reason: string; original: Shown | null; sameCode: boolean;
}

// ---- Suggesting a change on GitHub. The demo has none of this. ----
/** Exactly what would be created. The id is a checksum of all of it. */
export interface Suggestion {
  id: string;
  repository: string;
  base: string;
  branch: string;
  file: string;
  /** The change as a short diff. */
  diff: { sign: " " | "-"; line: number; text: string }[];
  title: string;
  body: string;
}
export interface SuggestionCheck { possible: boolean; reasons: string[] }
export type SuggestionAnswer = { possible: true; suggestion: Suggestion } | { possible: false; reasons: string[] };
