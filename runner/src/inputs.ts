// Fingerprints everything that could change a result, so all runs of a batch are
// provably the same test.
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { CLUSTER, IMAGE, ROOT, run } from "../../scripts/lib.mjs";

const FILES = [
  "runner/settings.yaml", "runner/VERDICT-RULES.md", "runner/VERDICT-RULES-V2.md", "runner/load.js", "runner/src", "scripts/lib.mjs", "scripts/chart.mjs",
  "experiments/phase-1/job.yaml", "sample-app/chart",
];

export interface Inputs {
  /** One checksum over everything below. */
  checksum: string;
  files: Record<string, string>;
  /** Image name -> the exact image on the cluster's node. */
  images: Record<string, string>;
}

const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

export async function fingerprint(imageTag: string, otherImages: string[]): Promise<Inputs> {
  const files: Record<string, string> = {};
  for (const entry of FILES) {
    const full = path.join(ROOT, entry);
    const inside = await readdir(full, { recursive: true, withFileTypes: true }).catch(() => null);
    const list = inside ? inside.filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)) : [full];
    for (const file of list.sort()) files[path.relative(ROOT, file)] = sha256(await readFile(file));
  }
  const images: Record<string, string> = {};
  for (const image of [`${IMAGE}:${imageTag}`, ...otherImages]) {
    images[image] = (await run("docker", ["exec", `${CLUSTER}-control-plane`, "crictl", "inspecti", "-o", "go-template", "--template", "{{.status.id}}", image])).trim();
  }
  return { checksum: sha256(JSON.stringify({ files, images })), files, images };
}
