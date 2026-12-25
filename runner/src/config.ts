// Reads settings.yaml and refuses anything that does not match the chart.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { CHART } from "../../scripts/lib.mjs";

export const RUNNER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const CONTAINER = "Deployment/sample-app.spec.template.spec.containers[app]";
// The one place in the final YAML that each kind of setting may change.
const TARGETS = {
  memoryLimit: () => `${CONTAINER}.resources.limits.memory`,
  cpuLimit: () => `${CONTAINER}.resources.limits.cpu`,
  livenessProbe: () => `${CONTAINER}.livenessProbe`,
  readinessProbe: () => `${CONTAINER}.readinessProbe`,
  replicas: () => "Deployment/sample-app.spec.replicas",
  poolSize: (env?: string) => `${CONTAINER}.env[${env}]`,
  requestTimeout: (env?: string) => `${CONTAINER}.env[${env}]`,
};
export type Kind = keyof typeof TARGETS;

export interface Setting {
  name: string;
  path: string;
  kind: Kind;
  env?: string;
  appDefault?: number;
  /** The setting's value in the chart. */
  value: unknown;
  /** The field that must disappear from the final YAML. */
  target: string;
}

export async function loadSettings(file = path.join(RUNNER, "settings.yaml")): Promise<Setting[]> {
  const values: unknown = parse(await readFile(path.join(CHART, "values.yaml"), "utf8"));
  const listed: unknown = parse(await readFile(file, "utf8"))?.settings;
  const problems: string[] = [];
  const settings: Setting[] = [];
  if (!Array.isArray(listed) || listed.length === 0) throw new Error(`${file} has no "settings" list`);

  for (const item of listed) {
    const { name, path: valuePath, kind, env, appDefault } = item ?? {};
    const label = `setting "${name ?? "?"}"`;
    if (typeof name !== "string" || !/^[a-z][a-z0-9-]*$/.test(name) || name === "normal") {
      problems.push(`${label}: the name must use a-z, 0-9 and "-", and must not be "normal"`);
      continue;
    }
    if (settings.some((other) => other.name === name)) problems.push(`${label} is listed twice`);
    if (typeof kind !== "string" || !Object.hasOwn(TARGETS, kind)) {
      problems.push(`${label}: unknown kind "${kind}". Use one of: ${Object.keys(TARGETS).join(", ")}`);
      continue;
    }
    if ((kind === "poolSize" || kind === "requestTimeout") && typeof env !== "string") {
      problems.push(`${label}: kind "${kind}" also needs "env"`);
      continue;
    }
    const value = String(valuePath).split(".").reduce<any>((at, key) => at?.[key], values);
    if (value === undefined || value === null) {
      problems.push(`${label}: path "${valuePath}" has no value in the chart's values.yaml`);
      continue;
    }
    settings.push({ name, path: valuePath, kind: kind as Kind, env, appDefault, value, target: TARGETS[kind as Kind](env) });
  }
  if (problems.length > 0) throw new Error(`${file} does not match the chart:\n  ${problems.join("\n  ")}`);
  return settings;
}
