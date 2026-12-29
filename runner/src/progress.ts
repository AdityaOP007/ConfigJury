// Tells the website's worker what the runner is doing. A runner started by hand reports nothing.
import { saveJson } from "./cleanup.ts";

/** The four steps of a run, in order. */
export type Step = "install" | "load" | "failure" | "cleanup";
export interface Progress {
  position: number;
  attempt: number;
  /** In the repeat of a noisy round. */
  again: boolean;
  step: Step;
  stepStartedAt: string;
}

let file: string | null = null;
let now: Partial<Progress> = {};
let saved: Promise<void> = Promise.resolve();

export function reportTo(target: string): void {
  file = target;
}

/** Never waits and never fails, so that it cannot disturb a measurement. */
export function report(change: Partial<Progress>): void {
  if (!file) return;
  const target = file;
  const state = (now = { ...now, ...change, stepStartedAt: new Date().toISOString() });
  saved = saved.then(() => saveJson(target, state)).catch(() => {});
}
