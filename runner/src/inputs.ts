// Fingerprints everything that could change a result, so all runs of a batch are
// provably the same test.
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { CLUSTER, ROOT, run } from "../../scripts/lib.mjs";
import { chartPlace } from "./chart.ts";
import { projectFiles, type Project } from "./project.ts";

const FILES = [
  "runner/settings.yaml", "runner/VERDICT-RULES.md", "runner/VERDICT-RULES-V2.md", "runner/VERDICT-RULES-V3.md", "runner/VERDICT-RULES-V4.md", "runner/visitors.js", "runner/src",
  "scripts/lib.mjs", "scripts/chart.mjs", "experiments/phase-1/job.yaml",
];

export interface Inputs {
  /** One checksum over everything below. */
  checksum: string;
  files: Record<string, string>;
  /** Image name -> the exact image on the cluster's node. */
  images: Record<string, string>;
}

const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

export async function fingerprint(project: Project, imageNames: string[]): Promise<Inputs> {
  const files: Record<string, string> = {};
  for (const entry of FILES) {
    const full = path.join(ROOT, entry);
    const inside = await readdir(full, { recursive: true, withFileTypes: true }).catch(() => null);
    const list = inside ? inside.filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)) : [full];
    for (const file of list.sort()) files[path.relative(ROOT, file)] = sha256(await readFile(file));
  }
  if ("oci" in project.chart) files[`${project.chart.oci} ${project.chart.version}`] = sha256(await readFile(await chartPlace(project)));
  Object.assign(files, await projectFiles(project));
  const images: Record<string, string> = {};
  for (const image of imageNames) {
    images[image] = (await run("docker", ["exec", `${CLUSTER}-control-plane`, "crictl", "inspecti", "-o", "go-template", "--template", "{{.status.id}}", image])).trim();
  }
  return { checksum: sha256(JSON.stringify({ files, images })), files, images };
}
