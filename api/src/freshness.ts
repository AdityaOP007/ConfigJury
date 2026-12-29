// Is a verdict still about the app of today? A test is compared with today's image, chart, tested
// settings and rules. If something cannot be known, the verdict counts as out of date.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { INPUTS } from "../../runner/src/batch.ts";
import { RESULTS } from "../../runner/src/cleanup.ts";
import { LATEST_RULES } from "../../runner/src/verdict.ts";
import { ROOT } from "./files.ts";
import type { Info } from "./projects.ts";
import type { Freshness } from "./types.ts";

/** What the database knows about the test. */
export interface Tested { batch: string; imageTag: string | null; rulesVersion: number | null; rulesChecksum: string | null }

const sha256 = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");
const known = new Map<string, Record<string, string>>();
/** The checksums that were saved with the batch. They never change, so they are read once. */
function filesOf(batch: string): Record<string, string> | null {
  if (!/^[\w-]+$/.test(batch)) return null;
  const results = process.env.CONFIGJURY_RESULTS ?? RESULTS;
  for (const file of [path.join(INPUTS, `${batch}.json`), path.join(results, batch, "inputs.json")]) {
    const found = known.get(file);
    if (found) return found;
    try {
      const { files } = JSON.parse(readFileSync(file, "utf8")) as { files: Record<string, string> };
      known.set(file, files);
      return files;
    } catch {} // Not there: look in the next place.
  }
  return null;
}

export function freshnessOf(tested: Tested, info: Info): Freshness {
  const outdated = changedSince(tested, info), version = tested.rulesVersion;
  const onlyRules = outdated.length === 1 && outdated[0]!.startsWith("the rules (");
  return { outdated, earlierRules: onlyRules && version !== null && version < LATEST_RULES ? version : null };
}

/** What changed since the test, in words that follow "Changed since then:". Empty: nothing. */
export function changedSince(tested: Tested, info: Info): string[] {
  const changes: string[] = [];
  const { project, files: today } = info;
  if (!project) return ["the project file, which cannot be read"];

  const before = filesOf(tested.batch);
  const places = [...("path" in project.chart ? [project.chart.path] : []), ...project.valuesFiles].map((p) => path.relative(ROOT, p));
  const isChart = (file: string) => places.some((p) => file === p || file.startsWith(`${p}/`));
  const file = path.relative(ROOT, path.join(project.folder, "configjury.yaml"));
  if (!before) changes.push("unknown, because no record of the tested files was kept");
  else {
    if (tested.imageTag === null || ("build" in project.image && !info.checked)) changes.push("the app, or it was not checked again");
    else if (tested.imageTag !== ("pull" in project.image ? project.image.pull.slice(project.image.pull.lastIndexOf(":") + 1) : info.checked!.imageTag)) changes.push("the app’s image");
    const now = "oci" in project.chart ? { ...today, [`${project.chart.oci} ${project.chart.version}`]: project.chart.sha256 } : today;
    // The first batches are older than projects/. A file that did not exist then is no change of the chart.
    const older = before[file] === undefined;
    const chart = new Set([...Object.keys(before), ...Object.keys(now)].filter((f) => (isChart(f) || f.startsWith("oci://")) && !(older && f.startsWith("projects/"))));
    if ([...chart].some((f) => before[f] !== now[f])) changes.push("the chart or its values");
    if (older) changes.push("the file with the tested settings, which is a new one now");
    else if (before[file] !== today[file]) changes.push("the tested settings");
  }
  const rules = path.join(ROOT, `runner/VERDICT-RULES-V${LATEST_RULES}.md`);
  if (tested.rulesVersion !== LATEST_RULES) changes.push(`the rules (version ${tested.rulesVersion ?? "unknown"}, now ${LATEST_RULES})`);
  else if (tested.rulesChecksum !== sha256(rules)) changes.push("the text of the rules");
  return changes;
}
