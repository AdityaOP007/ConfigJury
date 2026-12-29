// Turns a chart into its final YAML, removes one line from it, and proves that nothing else changed.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parse, parseAllDocuments, stringify } from "yaml";
import { assertOnlyRemoved, differences, flattenYaml } from "../../scripts/chart.mjs";
import { helm, run } from "../../scripts/lib.mjs";
import { RUNNER, type Kind, type Setting } from "./config.ts";
import { type Project, type ProjectSetting } from "./project.ts";
import { refusals } from "./safety.ts";

export interface Probe { periodSeconds: number; timeoutSeconds: number; failureThreshold: number }
/** What the chart itself says about the app. */
export interface Facts {
  copies: number;
  graceSeconds: number;
  readiness: Probe | null;
  liveness: Probe | null;
  /** Labels of the app's pods. */
  labels: Record<string, string>;
  container: string;
  /** The Service's port that leads to the app. */
  servicePort: number;
  /** All images that the copies need, without the app's own one. */
  otherImages: string[];
  settings: Setting[];
  /** Lines of configjury.yaml that are no longer in the values, for example after a suggested removal was merged. */
  gone: string[];
}

const DOWNLOADS = path.join(RUNNER, "downloads"); // Ignored by Git.

/** The chart's folder or file. A chart from the internet is downloaded once, and its checksum must fit. */
export async function chartPlace({ chart }: Project): Promise<string> {
  if ("path" in chart) {
    if (!existsSync(path.join(chart.path, "Chart.yaml"))) throw new Error(`there is no Helm chart in ${chart.path}`);
    return chart.path;
  }
  const file = path.join(DOWNLOADS, `${chart.sha256}.tgz`);
  if (!existsSync(file)) {
    await mkdir(DOWNLOADS, { recursive: true });
    const folder = await mkdtemp(path.join(DOWNLOADS, "new-"));
    try {
      await run("helm", ["pull", chart.oci, "--version", chart.version, "--destination", folder]);
      const [name] = (await run("ls", [folder])).trim().split("\n");
      await rename(path.join(folder, name!), file);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  }
  const sha256 = createHash("sha256").update(await readFile(file)).digest("hex");
  if (sha256 !== chart.sha256) {
    await rm(file);
    throw new Error(`the chart ${chart.oci} ${chart.version} has the checksum ${sha256}, but configjury.yaml expects ${chart.sha256}`);
  }
  return file;
}

const isTestHook = (o: any) => String(o.metadata?.annotations?.["helm.sh/hook"] ?? "").split(",").some((h) => h.trim().startsWith("test"));
const nameOfImage = (image: Project["image"], tag: string) => ("pull" in image ? image.pull : `${image.name}:${tag}`);

/** The Kubernetes objects of one copy. With a setting, that setting is removed. */
export async function render(project: Project, setting: Pick<ProjectSetting, "value" | "line"> | null, { namespace = "configjury-run-check", imageTag = "check" } = {}): Promise<any[]> {
  const values = project.valuesFiles.flatMap((f) => ["-f", f]);
  const text = await helm(["template", project.release, await chartPlace(project), "--namespace", namespace, ...values, ...(setting?.value ? ["--set", `${setting.value}=null`] : [])]);
  const objects = parseAllDocuments(text).flatMap((d) => {
    if (d.errors.length > 0) throw new Error(`the chart makes invalid YAML: ${d.errors[0]!.message}`);
    const o = d.toJS() as any;
    return o && !isTestHook(o) ? (o.kind === "List" ? o.items : [o]) : [];
  });
  const { deployment, container } = appOf(project, objects);
  container.image = nameOfImage(project.image, imageTag);
  if (container.imagePullPolicy === "Always") container.imagePullPolicy = "IfNotPresent"; // The image is on this computer only.
  if (setting?.line) {
    const [place, ...rest] = setting.line.split(".");
    if (place === "replicas") delete deployment.spec.replicas;
    else if (place === "env") container.env = (container.env ?? []).filter((e: any) => e.name !== rest.join("."));
    else if (place === "resources") delete container.resources?.limits?.[rest[1]!];
    else delete container[place!];
  }
  return objects;
}

function appOf(project: Project, objects: any[]): { deployment: any; container: any } {
  const { app } = project;
  const deployment = objects.find((o) => o.kind === "Deployment" && o.metadata.name === app.deployment);
  const have = (kind: string) => objects.filter((o) => o.kind === kind).map((o) => o.metadata.name).join(", ") || "none";
  if (!deployment) throw new Error(`the chart makes no Deployment called "${app.deployment}". It makes: ${have("Deployment")}`);
  const containers: any[] = deployment.spec.template.spec.containers;
  const container = app.container === null ? containers[0] : containers.find((c) => c.name === app.container);
  if (!container) throw new Error(`the Deployment has no container called "${app.container}". It has: ${containers.map((c) => c.name).join(", ")}`);
  if (app.container === null && containers.length > 1) throw new Error(`the Deployment has several containers. Say which one is the app, with "container" under "app": ${containers.map((c) => c.name).join(", ")}`);
  return { deployment, container };
}

/** An empty line, such as "replicas:", is the same as no line. */
export function fieldsOf(objects: any[] | string): Map<string, unknown> {
  const fields: Map<string, unknown> = flattenYaml(typeof objects === "string" ? objects : toYaml(objects));
  for (const [key, value] of fields) if (value === null || value === undefined) fields.delete(key);
  return fields;
}
export const toYaml = (objects: any[]) => objects.map((o) => stringify(o, { aliasDuplicateObjects: false, lineWidth: 0 })).join("---\n");

const probe = (p: any): Probe | null => (p ? { periodSeconds: p.periodSeconds ?? 10, timeoutSeconds: p.timeoutSeconds ?? 1, failureThreshold: p.failureThreshold ?? 3 } : null);

const holds = (values: any, where: string): boolean => {
  for (const key of where.split(".")) {
    if (typeof values !== "object" || values === null || !(key in values)) return false;
    values = values[key];
  }
  return values !== null;
};
/** The files that can set a value, the strongest last. null: the chart comes from the internet, so its own values are not at hand. */
export const valuesFilesOf = ({ chart, valuesFiles }: Project): string[] | null => ("path" in chart ? [path.join(chart.path, "values.yaml"), ...valuesFiles] : null);
async function goneFrom(project: Project): Promise<string[]> {
  const files = valuesFilesOf(project);
  if (!files) return [];
  const values = await Promise.all(files.map(async (f) => parse(await readFile(f, "utf8").catch(() => "")) as unknown));
  return project.settings.filter((s) => s.value !== null && !values.some((v) => holds(v, s.value!))).map((s) => s.name);
}

/** Which line of the final YAML disappears, and what kind of line is it? */
function recognise(project: Project, container: string, s: ProjectSetting, normal: Map<string, unknown>, without: Map<string, unknown>): Setting {
  const base = `Deployment/${project.app.deployment}.spec`, app = `${base}.template.spec.containers[${container}]`;
  const { removed, added, changed } = differences(normal, without);
  const gone = [...removed, ...changed];
  const what = s.value ? `removing "${s.value}" from the values` : `removing the line "${s.line}"`;
  if (gone.length + added.length === 0) throw new Error(`${s.name}: ${what} changes nothing in the final YAML. ${s.value ? `Perhaps the chart has it built in. Then use "line" instead of "value"` : "The chart does not have this line"}`);
  const lines: [RegExp, Kind][] = [
    [/^\.replicas$/, "replicas"], [/^(\.readinessProbe)[.[]?/, "readinessProbe"], [/^(\.livenessProbe)[.[]?/, "livenessProbe"],
    [/^(\.resources\.limits\.memory)$/, "memoryLimit"], [/^(\.resources\.limits\.cpu)$/, "cpuLimit"], [/^(\.env\[[^\]]+\])/, "env"],
  ];
  for (const [pattern, kind] of lines) {
    const place = kind === "replicas" ? base : app;
    const match = gone.map((f) => (f.startsWith(place) ? pattern.exec(f.slice(place.length)) : null)).find(Boolean);
    if (!match) continue;
    const target = place + (match[1] ?? match[0]);
    assertOnlyRemoved(s.name, target, normal, without);
    const env = kind === "env" ? target.slice(app.length + 5, -1) : undefined;
    const value = kind === "replicas" || kind.endsWith("Limit") ? normal.get(target) : kind === "env" ? normal.get(`${target}.value`) : target.slice(place.length + 1);
    return { name: s.name, path: s.value ?? s.line!, kind: s.shopKind ?? kind, env, appDefault: s.appDefault, testedWhen: s.testedWhen ?? undefined, value, target, failures: s.failures };
  }
  throw new Error(`${s.name}: ${what} changes ${gone.concat(added).slice(0, 4).join(", ")}. ConfigJury can test replicas, readinessProbe, livenessProbe and environment values of the app`);
}

const SUITS: Partial<Record<Kind, string[]>> = { replicas: ["gentle", "crash"], readinessProbe: ["freeze"], livenessProbe: ["freeze"], memoryLimit: [], cpuLimit: [] };

/** Reads what a test must know from the final YAML, and refuses what is not safe or cannot work. Needs no cluster. */
export async function readFacts(project: Project): Promise<Facts> {
  const objects = await render(project, null);
  const unsafe = refusals(objects, "configjury-run-check");
  if (unsafe.length > 0) throw new Error(`ConfigJury does not install this chart:\n  - ${unsafe.join("\n  - ")}`);
  const normal = fieldsOf(objects);
  const again = differences(normal, fieldsOf(await render(project, null)));
  const random = [...again.removed, ...again.added, ...again.changed];
  if (random.length > 0) throw new Error(`the chart gives another result each time, so copies would differ: ${random.slice(0, 5).join(", ")}. Set a fixed value for it in the values file`);

  const { deployment, container } = appOf(project, objects);
  const pod = deployment.spec.template.spec;
  const service = objects.find((o) => o.kind === "Service" && o.metadata.name === project.app.service);
  if (!service) throw new Error(`the chart makes no Service called "${project.app.service}". It makes: ${objects.filter((o) => o.kind === "Service").map((o) => o.metadata.name).join(", ") || "none"}`);
  const portOf = (p: any) => (typeof p.targetPort === "string" ? container.ports?.find((c: any) => c.name === p.targetPort)?.containerPort : (p.targetPort ?? p.port));
  const servicePort = service.spec.ports.find((p: any) => portOf(p) === project.app.port)?.port;
  if (!servicePort) throw new Error(`the Service "${project.app.service}" has no port that leads to port ${project.app.port} of the app`);

  const gone = await goneFrom(project);
  const settings = await Promise.all(project.settings.filter((s) => !gone.includes(s.name)).map(async (s) => recognise(project, container.name, s, normal, fieldsOf(await render(project, s)))));
  const copies = deployment.spec.replicas ?? 1;
  const [readiness, liveness] = [probe(container.readinessProbe), probe(container.livenessProbe)];
  const problems: string[] = [];
  for (const s of settings) {
    const suits = SUITS[s.kind];
    const wrong = suits ? s.failures.filter((f) => !suits.includes(f)) : [];
    if (wrong.length > 0) problems.push(suits!.length === 0 ? `${s.name}: a memory or CPU limit cannot be tested. No failure makes the app use much memory or CPU, so a test would say nothing. Leave out "failures"` : `${s.name}: ${wrong.join(" and ")} would say nothing about this line. Use: ${suits!.join(", ")}`);
    if (s.kind === "replicas" && copies < 2 && s.failures.length > 0) problems.push(`${s.name}: the chart starts ${copies} copy, and Kubernetes also starts 1 without this line. Set 2 or more in the values file`);
    if (s.kind === "env" && s.failures.length > 0 && !s.testedWhen) problems.push(`${s.name}: say with "testedWhen" which visitors use this value. Otherwise nobody knows whether the test tried it`);
    if (s.kind !== "replicas" && copies < 2 && s.failures.includes("freeze") && s.kind === "readinessProbe") problems.push(`${s.name}: with only 1 copy, a readiness probe cannot send visitors to another copy. Set 2 or more in the values file`);
  }
  if (settings.some((s) => s.failures.includes("freeze")) && !readiness && !liveness) problems.push("a freeze needs a readiness or a liveness probe in the normal copy, because its moments are counted from their checks");
  if (problems.length > 0) throw new Error(problems.join("\n  - "));

  const podSpecs = objects.map((o) => (o.kind === "Pod" ? o.spec : o.kind === "CronJob" ? null : o.spec?.template?.spec)).filter(Boolean);
  const own = container.image;
  const images = podSpecs.flatMap((p) => [...(p.initContainers ?? []), ...(p.containers ?? [])]).map((c: any) => String(c.image)).filter((i) => i !== own);
  return {
    copies, graceSeconds: pod.terminationGracePeriodSeconds ?? 30, readiness, liveness, labels: deployment.spec.selector.matchLabels, container: container.name,
    servicePort, otherImages: [...new Set(images)].sort(), settings, gone,
  };
}

/** Installs one copy, and proves that what was installed is the normal one without exactly this setting. */
export async function installCopy(project: Project, setting: Setting | null, namespace: string, imageTag: string): Promise<string> {
  const removal = setting ? project.settings.find((s) => s.name === setting.name)! : null;
  const [normal, wanted] = await Promise.all([render(project, null, { namespace, imageTag }), render(project, removal, { namespace, imageTag })]);
  const unsafe = refusals(wanted, namespace);
  if (unsafe.length > 0) throw new Error(`refused: ${unsafe.join("; ")}`);
  if (setting) assertOnlyRemoved(setting.name, setting.target, fieldsOf(normal), fieldsOf(wanted));
  // Helm installs exactly this YAML. The same way for every copy, with or without a removed line.
  const folder = await mkdtemp(path.join(tmpdir(), "configjury-chart-"));
  try {
    await mkdir(path.join(folder, "templates"));
    await Promise.all([
      writeFile(path.join(folder, "Chart.yaml"), "apiVersion: v2\nname: configjury-copy\nversion: 1.0.0\n"),
      writeFile(path.join(folder, "all.yaml"), toYaml(wanted), { mode: 0o600 }),
      writeFile(path.join(folder, "templates/all.yaml"), `{{ .Files.Get "all.yaml" }}\n`),
    ]);
    await helm(["upgrade", "--install", project.release, folder, "--namespace", namespace, "--wait", "--timeout", "3m"]);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
  const manifest: string = await helm(["get", "manifest", project.release, "-n", namespace]);
  const { removed, added, changed } = differences(fieldsOf(wanted.filter((o) => !o.metadata?.annotations?.["helm.sh/hook"])), fieldsOf(manifest));
  const all = [...removed, ...added, ...changed];
  if (all.length > 0) throw new Error(`what was installed differs from the chart: ${all.join(", ")}`);
  return manifest;
}

/** Secrets of a chart are not written into the results. */
export function withoutSecrets(manifest: string): string {
  return toYaml(parseAllDocuments(manifest).map((d) => d.toJS() as any).filter(Boolean).map((o) => {
    if (o.kind !== "Secret") return o;
    const hide = (group: any) => group && Object.fromEntries(Object.keys(group).map((k) => [k, "(not saved)"]));
    return { ...o, ...(o.data && { data: hide(o.data) }), ...(o.stringData && { stringData: hide(o.stringData) }) };
  }));
}

