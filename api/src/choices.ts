// What can be started from the website: only the pairs of setting and failure that
// runner/settings.yaml already uses for verdicts.
import { readFileSync } from "node:fs";
import path from "node:path";
import { parse } from "yaml";
import { loadSettings } from "../../runner/src/config.ts";
import { FULL_ROUNDS, planRuns, type VerdictFailure } from "../../runner/src/plan.ts";
import { estimateSeconds } from "../../runner/src/session.ts";
import { notes, readSettingsFile, ROOT } from "./files.ts";
import type { Choice, Failure, TestKind } from "./types.ts";

const FAILURES: Failure[] = ["gentle", "crash", "freeze", "stall"];
/** Checking the images and settings before the first run. */
const START_SECONDS = 15;

const experiments: Record<string, Record<string, unknown>> = parse(readFileSync(path.join(ROOT, "runner/settings.yaml"), "utf8")).verdictExperiments;
const settings = await loadSettings();

export const failuresFor = (setting: string): Failure[] =>
  FAILURES.filter((failure) => Object.values(experiments).some((e) => Array.isArray(e[failure]) && (e[failure] as string[]).includes(setting)));

export const isAllowed = (setting: string, failure: string): boolean => (failuresFor(setting) as string[]).includes(failure);

export const secondsFor = (runs: { failure: string; setting: string | null }[]): number =>
  estimateSeconds(runs as { failure: VerdictFailure; setting: string | null }[], settings);

export function estimateFor(kind: TestKind, setting: string, failure: Failure): number {
  const runs = planRuns("estimate", { [failure]: [setting] }, FULL_ROUNDS);
  return START_SECONDS + secondsFor(kind === "quick" ? runs.slice(0, 2) : runs);
}

export function choices(): Choice[] {
  return readSettingsFile().settings.map(({ name, key, control }) => {
    const failures = failuresFor(name).map((failure) => ({
      failure, title: notes.failures[failure].title, whatHappens: notes.failures[failure].whatHappened,
      quickSeconds: estimateFor("quick", name, failure), fullSeconds: estimateFor("full", name, failure),
    }));
    const reason = notes.settings[name]?.cannotStart ?? null;
    if (failures.length === 0 && !reason) throw new Error(`notes.json does not say why ${name} cannot be tested`);
    return { setting: name, key, control, failures, cannotStart: failures.length === 0 ? reason : null };
  });
}
