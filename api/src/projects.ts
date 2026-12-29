// The apps in projects/, as the website sees them. A new folder appears without a restart.
import { checksumFor, readCheck, sourcesOf, type Checked } from "../../runner/src/check.ts";
import { readFacts, type Facts } from "../../runner/src/chart.ts";
import { checksumOf, loadProject, missingValues, projectFiles, projectNames, PROJECT_NAME, SHOP, type Project } from "../../runner/src/project.ts";
import type { ProblemCode, ProjectSummary } from "./types.ts";

export { SHOP };

export interface Info {
  name: string;
  /** null: the file has a problem. */
  project: Project | null;
  /** Read from the chart. null for an app that was not checked yet: nothing is downloaded just to show a page. */
  facts: Facts | null;
  checked: Checked | null;
  /** Checksums of the project's files, by their path. */
  files: Record<string, string>;
  /** Why no test can start now, or null. */
  problem: ProblemCode | null;
}

/** When this computer passed the check. */
export const checkedAt = ({ checked }: Info) => (checked && !checked.elsewhere ? checked.passedAt : null);

/** Rendering a chart once per line takes a while, so pages that ask at the same moment share one answer. */
const cache = new Map<string, { key: string; info: Promise<Info> }>();

export async function projectInfo(name: string): Promise<Info | null> {
  if (!PROJECT_NAME.test(name) || !(await projectNames()).includes(name)) return null;
  const project = await loadProject(name).catch(() => null);
  if (!project) return { name, project: null, facts: null, checked: null, files: {}, problem: "project_broken" };
  const files = await projectFiles(project).catch(() => null);
  if (!files) return { name, project: null, facts: null, checked: null, files: {}, problem: "project_broken" };
  const checked = await readCheck(name);
  const missing = missingValues(project).length > 0;
  const sources = await sourcesOf(project).catch(() => null);
  const key = checksumOf({ files, checked, missing, sources });
  const old = cache.get(name);
  if (old?.key === key) return old.info;
  // The runner looks again before each test, and also builds the image. This is only for the page.
  const look = async (): Promise<Info> => {
    const fresh = checked !== null && (await checksumFor(project, checked.imageTag)) === checked.checksum && (checked.sources ?? sources) === sources;
    const facts = fresh || project.isShop ? await readFacts(project).catch(() => null) : null;
    return { name, project, facts, checked: fresh ? checked : null, files, problem: !fresh || checked.elsewhere ? "not_checked" : missing ? "values_missing" : null };
  };
  const info = look();
  cache.set(name, { key, info });
  info.catch(() => { if (cache.get(name)?.info === info) cache.delete(name); }); // The next page tries again.
  return info;
}

export async function allProjects(): Promise<ProjectSummary[]> {
  const infos = await Promise.all((await projectNames()).map(projectInfo));
  return infos.flatMap((i) => (i ? [{ name: i.name, title: i.project?.title ?? i.name, checkedAt: checkedAt(i) }] : []));
}
