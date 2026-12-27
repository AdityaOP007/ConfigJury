// "pnpm run app init": suggests a configjury.yaml from a chart. Whoever knows the app finishes it.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parse, parseAllDocuments } from "yaml";
import { helm, run } from "../../scripts/lib.mjs";
import { PROJECTS, PROJECT_NAME } from "./project.ts";
import { refusals } from "./safety.ts";

export interface InitOptions { chart: string; version?: string; values?: string }

/** Where in the values is this number of copies, or this environment value? */
function valuePaths(values: unknown, at: string[] = []): { path: string; value: unknown }[] {
  if (typeof values !== "object" || values === null || Array.isArray(values)) return [{ path: at.join("."), value: values }];
  return Object.entries(values).flatMap(([k, v]) => valuePaths(v, [...at, k]));
}

export async function init(name: string, { chart, version, values }: InitOptions): Promise<string> {
  if (!PROJECT_NAME.test(name)) throw new Error(`"${name}" cannot be a project name. Use a-z, 0-9 and "-", at most 30 characters`);
  const folder = path.join(PROJECTS, name), file = path.join(folder, "configjury.yaml");
  if (existsSync(file)) throw new Error(`projects/${name}/configjury.yaml exists already. It was not changed`);
  const oci = chart.startsWith("oci://");
  if (oci && !version) throw new Error("A chart from the internet needs a fixed --version, so that every test uses the same one");
  const temporary = await mkdtemp(path.join(tmpdir(), "configjury-init-"));
  try {
    let place = path.resolve(chart), sha256 = "";
    if (oci) {
      await run("helm", ["pull", chart, "--version", version!, "--destination", temporary]);
      place = path.join(temporary, (await readdir(temporary))[0]!);
      sha256 = createHash("sha256").update(await readFile(place)).digest("hex");
    } else if (!existsSync(path.join(place, "Chart.yaml"))) throw new Error(`There is no Helm chart in ${place}`);
    const more = values ? ["-f", path.resolve(values)] : [];
    const render = async (extra: string[] = []) => parseAllDocuments(await helm(["template", name, place, "--namespace", "configjury-run-init", ...more, ...extra]))
      .map((d) => d.toJS() as any).filter((o) => o && !String(o.metadata?.annotations?.["helm.sh/hook"]).startsWith("test"));
    const objects = await render().catch((error) => {
      throw new Error(`Helm cannot use this chart yet. It may need some values: write them into a file, and give it with --values.\n${error.message}`);
    });
    const unsafe = refusals(objects, "configjury-run-init");

    const deployments = objects.filter((o) => o.kind === "Deployment"), services = objects.filter((o) => o.kind === "Service");
    if (deployments.length === 0) throw new Error("This chart makes no Deployment, so ConfigJury cannot test it");
    // The app is most likely the Deployment that a Service leads to and that has probes.
    const leads = (s: any, d: any) => s.spec.selector && Object.entries(s.spec.selector).every(([k, v]) => d.spec.template.metadata.labels?.[k] === v);
    const score = (d: any) => Number(services.some((s) => leads(s, d))) * 2 + Number(Boolean(d.spec.template.spec.containers[0].readinessProbe));
    const app = deployments.toSorted((a, b) => score(b) - score(a))[0];
    const container = app.spec.template.spec.containers[0];
    const service = services.find((s) => leads(s, app));
    const ports: any[] = container.ports ?? [];
    const http = ports.find((p) => p.name === "http") ?? ports[0];
    const probePath = container.readinessProbe?.httpGet?.path ?? /https?:\/\/[^/]+(\/\S*)|localhost:\d+(\/\S*)/.exec((container.readinessProbe?.exec?.command ?? []).join(" "))?.slice(1).find(Boolean);

    // Which values can be set to null, so that the line disappears? Tried out, not guessed.
    const defaults = parse(await helm(["show", "values", place])) ?? {};
    const given = values ? parse(await readFile(path.resolve(values), "utf8")) : {};
    const paths = [...new Map([...valuePaths(defaults), ...valuePaths(given)].map((p) => [p.path, p])).values()].filter((p) => p.value !== null && /^[A-Za-z][\w.-]*$/.test(p.path));
    const without = async (value: string) => (await render(["--set", `${value}=null`]).catch(() => [])).find((o) => o.kind === "Deployment" && o.metadata.name === app.metadata.name);
    const copies = app.spec.replicas ?? 1;
    const lines: string[] = [];
    let replicasAt: string | null = null;
    for (const p of paths.filter((p) => String(p.value) === String(copies) && /repl|cop|count/i.test(p.path))) {
      const d = await without(p.path);
      if (d && (d.spec.replicas ?? null) === null) { replicasAt = p.path; break; }
    }
    lines.push(app.spec.replicas === undefined ? "" : `  - { name: replicas, ${replicasAt ? `value: ${replicasAt}` : "line: replicas"}, failures: [crash, gentle] }${copies < 2 ? " # The chart starts 1 copy. Set 2 or more in the values file" : ""}`);
    const groups = [...new Set(paths.flatMap((p) => p.path.split(".").map((_, i, all) => all.slice(0, i + 1).join("."))))].filter((p) => /probe|ready|readiness|live/i.test(p)).sort((a, b) => a.length - b.length);
    for (const [kind, setting] of [["readinessProbe", "readiness-probe"], ["livenessProbe", "liveness-probe"]] as const) {
      if (!container[kind]) {
        lines.push(`  # The app has no ${kind}, so there is nothing to remove.`);
        continue;
      }
      let at: string | null = null;
      for (const p of groups) {
        const c = (await without(p))?.spec.template.spec.containers[0];
        if (c && !c[kind]) { at = p; break; }
      }
      lines.push(`  - { name: ${setting}, ${at ? `value: ${at}` : `line: ${kind}`}, failures: [freeze] }${at ? "" : " # Built into the chart, so it is removed from the final YAML"}`);
    }
    for (const e of (container.env ?? []).filter((e: any) => e.value !== undefined)) lines.push(`  # - { name: ${String(e.name).toLowerCase().replaceAll("_", "-")}, line: env.${e.name}, failures: [crash], testedWhen: { correct: [home] } }`);

    const secrets = new Map<string, Set<string>>();
    const existing = objects.filter((o) => o.kind === "Secret").map((o) => o.metadata.name);
    for (const o of objects) {
      const pod = o.spec?.template?.spec;
      for (const c of [...(pod?.initContainers ?? []), ...(pod?.containers ?? [])]) for (const e of c.env ?? []) {
        const ref = e.valueFrom?.secretKeyRef;
        if (ref && !existing.includes(ref.name)) secrets.set(ref.name, (secrets.get(ref.name) ?? new Set()).add(ref.key));
      }
    }
    const variable = (...parts: string[]) => parts.join("_").toUpperCase().replaceAll(/[^A-Z0-9]+/g, "_").replace(/^(\d)/, "_$1");
    const image = String(container.image);
    const text = `# Suggested by "pnpm run app init". Please read every line, and finish the ones marked TODO.
# Then run: pnpm run app check ${name}
name: ${name}
title: ${name}
chart: ${oci ? `{ oci: ${chart}, version: ${version}, sha256: ${sha256}${values ? ", values: ./values.yaml" : ""} }` : `{ path: ${JSON.stringify(path.relative(folder, place))}${values ? ", values: ./values.yaml" : ""} }`}
# TODO: the app's image. Either a folder with a Dockerfile:  { build: ./service, name: my/app }
# or a fixed one from the internet, with its checksum:       { pull: "name:version@sha256:..." }
# The chart uses: ${image}
image: { pull: ${JSON.stringify(image)} }
app: { deployment: ${app.metadata.name}, service: ${service?.metadata.name ?? "TODO"}, port: ${http?.containerPort ?? "TODO"}, ready: ${probePath ?? "/TODO"}${app.spec.template.spec.containers.length > 1 ? `, container: ${container.name}` : ""} }
${secrets.size === 0 ? "" : `# Test values only. They come from the environment, or from projects/${name}/.env, which Git ignores.
# "random" makes a new value for each run.
secrets:
${[...secrets].map(([secret, keys]) => `  ${secret}:\n${[...keys].map((k) => `    ${k}: { env: ${variable(name, "test", k)} }`).join("\n")}`).join("\n")}
`}
# TODO: what do visitors of this app ask for, and which answer is right? The shares say how often.
visitors:
  - { name: home, share: 1, get: /, expect: { status: 200 } }

# TODO, optional: something that is saved before the failure and must still be there afterwards.
# marker:
#   save: { post: /items, json: { name: marker }, id: id }
#   read: { get: "/items/{marker}", expect: { status: 200 } }

settings:
${lines.filter(Boolean).join("\n")}
${unsafe.length === 0 ? "" : `\n# NOT ALLOWED yet. Switch these off in a values file:\n${unsafe.map((u) => `# - ${u}`).join("\n")}\n`}`;
    await mkdir(folder, { recursive: true });
    if (values && !existsSync(path.join(folder, "values.yaml"))) await writeFile(path.join(folder, "values.yaml"), await readFile(path.resolve(values)));
    await writeFile(file, text, { flag: "wx" });
    return file;
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
