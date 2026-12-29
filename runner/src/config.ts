// The settings that can be tested, and the experiments that ConfigJury itself was built with.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import type { AppFailure } from "./project.ts";

export const RUNNER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export type Kind = "memoryLimit" | "cpuLimit" | "livenessProbe" | "readinessProbe" | "replicas" | "poolSize" | "requestTimeout" | "env";

export interface Setting {
  name: string;
  /** Its place in the chart's values, or in the final YAML. */
  path: string;
  kind: Kind;
  env?: string;
  appDefault?: number;
  /** For kind "env": which visitors must have come before a test says anything about the setting. */
  testedWhen?: { sent?: string[]; correct?: string[] };
  /** The setting's value in the normal copy. */
  value: unknown;
  /** The field that must disappear from the final YAML. */
  target: string;
  failures: AppFailure[];
}

const SETTINGS_FILE = path.join(RUNNER, "settings.yaml");

export interface Experiment {
  tests: Partial<Record<string, string[]>>;
  stopIfNeeded: string | null;
}

/** One of the sample shop's verdict experiments: which settings it removes in which failure. */
export async function loadExperiment(name: string, all: Pick<Setting, "name">[], failures: readonly string[], file = SETTINGS_FILE): Promise<Experiment> {
  const listed: any = parse(await readFile(file, "utf8"))?.verdictExperiments;
  if (!listed || !Object.hasOwn(listed, name)) throw new Error(`Unknown experiment "${name}". Use one of: ${Object.keys(listed ?? {}).join(", ")}`);
  const { stopIfNeeded = null, ...tests } = listed[name] ?? {};
  if (Object.keys(tests).length === 0) throw new Error(`${file}: "${name}" has no failures`);
  for (const [failure, names] of Object.entries<unknown>(tests)) {
    if (!failures.includes(failure)) throw new Error(`${file}: "${name}": unknown failure "${failure}"`);
    if (!Array.isArray(names) || names.length === 0) throw new Error(`${file}: "${name}": ${failure} has no settings`);
    for (const setting of names) {
      if (!all.some((s) => s.name === setting) || names.filter((n) => n === setting).length > 1) throw new Error(`${file}: "${name}": "${setting}" is unknown, was already removed, or is listed twice`);
    }
  }
  if (stopIfNeeded !== null && !Object.values<any>(tests).flat().includes(stopIfNeeded)) throw new Error(`${file}: "${name}": stopIfNeeded is not one of its settings`);
  return { tests, stopIfNeeded };
}
