// What can be started from the website: only the pairs of setting and failure that the
// project's configjury.yaml names.
import { beatOf, FULL_ROUNDS, planRuns, type VerdictFailure } from "../../runner/src/plan.ts";
import { estimateSeconds, waitSeconds } from "../../runner/src/session.ts";
import { notes, readSettingsFile } from "./files.ts";
import { projectInfo, SHOP, type Info } from "./projects.ts";
import type { Choice, Failure, TestKind } from "./types.ts";

/** Checking the images and settings before the first run. */
const START_SECONDS = 15;
/** Runs of a full test: ten rounds with two normal copies and one without the line. */
export const FULL_RUNS = FULL_ROUNDS * 3;
type Runs = { failure: string; setting: string | null }[];

/** Nothing can be tested once the line is gone from the values. */
export const failuresFor = (info: Info | null, setting: string): Failure[] => info?.facts?.gone.includes(setting) ? [] : info?.project?.settings.find((s) => s.name === setting)?.failures ?? [];
export const isAllowed = async (project: string, setting: string, failure: string): Promise<boolean> =>
  (failuresFor(await projectInfo(project), setting) as string[]).includes(failure);

export const secondsFor = ({ facts, checked }: Info, runs: Runs): number =>
  facts === null ? 0 : estimateSeconds(runs as { failure: VerdictFailure; setting: string | null }[], { ...facts, readyMs: checked?.readyMs, extraSeconds: checked?.extraSeconds });

export function estimateFor(info: Info, kind: TestKind, setting: string, failure: Failure): number {
  if (!info.facts) return 0;
  const tests = { [failure]: [setting] }, beat = beatOf(info.facts);
  return START_SECONDS + secondsFor(info, kind === "quick" ? planRuns("estimate", tests, FULL_ROUNDS, { beat }).slice(0, 2) : planRuns("estimate", tests, FULL_ROUNDS, { second: true, beat })) + (kind === "full" ? waitSeconds(FULL_ROUNDS) : 0);
}

/** The name of each line: for the shop as in its settings file, for others as in configjury.yaml. */
export function linesOf(info: Info): { name: string; key: string; control: boolean }[] {
  if (info.name === SHOP) return readSettingsFile().settings;
  return (info.project?.settings ?? []).map((s) => ({ name: s.name, key: s.value ?? s.line!, control: s.name.startsWith("control-") }));
}

export function choices(info: Info): Choice[] {
  if (!info.facts) return [];
  return linesOf(info).map(({ name, key, control }) => {
    const failures = failuresFor(info, name).map((failure) => ({
      failure, title: notes.failures[failure].title, whatHappens: notes.failures[failure].whatHappened,
      quickSeconds: estimateFor(info, "quick", name, failure), fullSeconds: estimateFor(info, "full", name, failure),
    }));
    const reason = info.facts!.gone.includes(name) ? "It was already removed from the settings file." : info.name === SHOP ? notes.settings[name]?.cannotStart : "Its configjury.yaml names no failure for it.";
    if (failures.length === 0 && !reason) throw new Error(`notes.json does not say why ${name} cannot be tested`);
    return { setting: name, key, control, failures, cannotStart: failures.length === 0 ? reason! : null };
  });
}
