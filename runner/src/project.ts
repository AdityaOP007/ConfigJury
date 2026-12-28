// Reads projects/<name>/configjury.yaml, which describes one app. All an app needs is in that file:
// nothing in ConfigJury's code knows about a certain app, except the sample shop's own extras.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { parseEnv } from "node:util";
import { parse } from "yaml";
import { ROOT } from "../../scripts/lib.mjs";

/** The tests can use a folder of their own. */
export const PROJECTS = process.env.CONFIGJURY_PROJECTS ?? path.join(ROOT, "projects");
/** The sample shop comes with ConfigJury. Only it has the database stall and the evidence for it. */
export const SHOP = "sample-shop";
export const PROJECT_NAME = /^[a-z][a-z0-9-]{0,29}$/;

export const APP_FAILURES = ["gentle", "crash", "freeze", "stall"] as const;
export type AppFailure = (typeof APP_FAILURES)[number];

export interface Expect {
  status: number;
  /** This text must be in the answer. */
  contains?: string;
  /** Path in the JSON answer, such as "0.name" or "length" -> its exact value. */
  json?: Record<string, unknown>;
  /** These paths must be there, with any value that is not empty. */
  has?: string[];
  /** Header name -> a text that must be in it. */
  header?: Record<string, string>;
}
export interface AppRequest { method: string; path: string; json?: unknown; form?: Record<string, string>; expect: Expect }
export interface Visitor extends AppRequest { name: string }

export interface Marker {
  /** Saves something and gives its id: with a request to the app, or with a command in one of the pods. */
  save: { request: AppRequest; id: string } | { in: string; command: string[] };
  read: AppRequest;
}

export interface ProjectSetting {
  name: string;
  /** Its place in the chart's values, which is set to null. */
  value: string | null;
  /** Or its place in the final YAML of the app's container, which is deleted. "replicas" is the Deployment's. */
  line: string | null;
  failures: AppFailure[];
  testedWhen: { sent?: string[]; correct?: string[] } | null;
  appDefault?: number;
  /** Extra evidence that only the sample shop has. */
  shopKind: "poolSize" | "requestTimeout" | null;
}

export interface Project {
  name: string;
  title: string;
  folder: string;
  chart: { path: string } | { oci: string; version: string; sha256: string };
  valuesFiles: string[];
  image: { build: string; dockerfile: string | null; name: string } | { pull: string; digest: string };
  release: string;
  app: { deployment: string; container: string | null; service: string; port: number; ready: string };
  secrets: Record<string, Record<string, { env: string } | "random">>;
  visitors: Visitor[];
  /** The names in the order in which they come, again and again. */
  order: string[];
  marker: Marker | null;
  settings: ProjectSetting[];
  isShop: boolean;
}

const isObject = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v);
const METHODS = ["get", "post", "put", "patch", "delete"];

/** Spreads the visitors evenly by their share, always in the same way. */
export function spread(shares: { name: string; share: number }[]): string[] {
  const divide = (a: number, b: number): number => (b === 0 ? a : divide(b, a % b));
  const by = shares.map((s) => s.share).reduce(divide);
  const parts = shares.map((s) => ({ name: s.name, share: s.share / by, credit: 0 }));
  const total = parts.reduce((sum, p) => sum + p.share, 0);
  return Array.from({ length: total }, () => {
    parts.forEach((p) => (p.credit += p.share));
    const next = parts.reduce((best, p) => (p.credit > best.credit ? p : best));
    next.credit -= total;
    return next.name;
  });
}

/** Turns the file into a project, or explains everything that is wrong with it at once. */
export function readProject(text: string, folder: string, file = path.join(folder, "configjury.yaml")): Project {
  let raw: any;
  try {
    raw = parse(text);
  } catch (error) {
    throw new Error(`${file} is not valid YAML: ${(error as Error).message}`);
  }
  const problems: string[] = [];
  const bad = (what: string) => void problems.push(what);
  const known = (value: unknown, where: string, names: string[]): Record<string, any> => {
    if (!isObject(value)) {
      bad(`"${where}" is missing or is not a group of names and values`);
      return {};
    }
    for (const key of Object.keys(value)) if (!names.includes(key)) bad(`"${where}" has an unknown name "${key}". Known: ${names.join(", ")}`);
    return value;
  };
  const word = (value: unknown, where: string, pattern = /\S/): string => {
    if (typeof value !== "string" || !pattern.test(value)) bad(`"${where}" is missing or not valid: ${JSON.stringify(value)}`);
    return String(value);
  };
  const KUBERNETES_NAME = /^[a-z0-9]([a-z0-9.-]{0,61}[a-z0-9])?$/;

  const top = known(raw, "the file", ["name", "title", "chart", "image", "app", "secrets", "visitors", "order", "marker", "settings"]);
  const name = word(top.name, "name", PROJECT_NAME);
  if (path.basename(folder) !== name) bad(`"name" is "${name}", but the folder is called "${path.basename(folder)}". They must be the same`);
  const isShop = name === SHOP;

  const c = known(top.chart, "chart", ["path", "oci", "version", "sha256", "values"]);
  const chart = c.oci !== undefined
    ? { oci: word(c.oci, "chart.oci", /^oci:\/\/[\w./-]+$/), version: word(c.version, "chart.version", /^v?\d+\.\d+\.\d+[\w.+-]*$/), sha256: word(c.sha256, "chart.sha256", /^[0-9a-f]{64}$/) }
    : { path: path.resolve(folder, word(c.path, "chart.path")) };
  const valuesFiles = (c.values === undefined ? [] : [c.values].flat()).map((v: unknown) => path.resolve(folder, word(v, "chart.values")));

  const i = known(top.image, "image", ["build", "dockerfile", "name", "pull"]);
  const pulled = /^([\w./-]+:[\w.-]+)@(sha256:[0-9a-f]{64})$/.exec(String(i.pull));
  if (i.pull !== undefined && !pulled) bad(`"image.pull" must name a version and its checksum: name:version@sha256:...`);
  const image = i.pull !== undefined
    ? { pull: pulled?.[1] ?? "", digest: pulled?.[2] ?? "" }
    : { build: path.resolve(folder, word(i.build, "image.build")), dockerfile: i.dockerfile === undefined ? null : path.resolve(folder, word(i.dockerfile, "image.dockerfile")), name: word(i.name, "image.name", /^[a-z0-9][a-z0-9._/-]*$/) };

  const a = known(top.app, "app", ["deployment", "container", "service", "port", "ready", "release"]);
  if (!Number.isInteger(a.port) || a.port < 1 || a.port > 65_535) bad(`"app.port" must be the port that the app's container listens on`);
  const app = {
    deployment: word(a.deployment, "app.deployment", KUBERNETES_NAME), container: a.container === undefined ? null : word(a.container, "app.container", KUBERNETES_NAME),
    service: word(a.service, "app.service", KUBERNETES_NAME), port: a.port, ready: word(a.ready, "app.ready", /^\/\S*$/),
  };
  const release = a.release === undefined ? name : word(a.release, "app.release", KUBERNETES_NAME);

  const secrets: Project["secrets"] = {};
  for (const [secret, entries] of Object.entries(top.secrets === undefined ? {} : isObject(top.secrets) ? top.secrets : (bad(`"secrets" must be a group of names`), {}))) {
    word(secret, "secrets", KUBERNETES_NAME);
    secrets[secret] = {};
    for (const [key, value] of Object.entries(isObject(entries) ? entries : {})) {
      const from = isObject(value) && Object.keys(value).join() === "env" && /^[A-Z][A-Z0-9_]*$/.test(String(value.env)) ? { env: String(value.env) } : value === "random" ? "random" as const : null;
      // The value itself is not repeated in the message: it may be a real password.
      if (!from) bad(`"secrets.${secret}.${key}" must be { env: NAME_OF_A_VARIABLE } or random. Never write a password in this file`);
      else secrets[secret][key] = from;
    }
    if (Object.keys(secrets[secret]).length === 0) bad(`"secrets.${secret}" is empty`);
  }

  const request = (value: unknown, where: string, extra: string[] = []): AppRequest => {
    const r = known(value, where, [...METHODS, "json", "form", "expect", ...extra]);
    const methods = METHODS.filter((m) => r[m] !== undefined);
    if (methods.length !== 1) bad(`"${where}" needs exactly one of: ${METHODS.join(", ")}`);
    if (r.json !== undefined && r.form !== undefined) bad(`"${where}" can have "json" or "form", not both`);
    if (r.form !== undefined && !(isObject(r.form) && Object.values(r.form).every((v) => typeof v === "string"))) bad(`"${where}.form" must have a text for each name`);
    const e = r.expect === undefined ? {} : known(r.expect, `${where}.expect`, ["status", "contains", "json", "has", "header"]);
    if (e.status !== undefined && !(Number.isInteger(e.status) && e.status >= 100 && e.status < 600)) bad(`"${where}.expect.status" must be a number such as 200`);
    if (e.contains !== undefined && typeof e.contains !== "string") bad(`"${where}.expect.contains" must be a text`);
    if (e.json !== undefined && !isObject(e.json)) bad(`"${where}.expect.json" must be a group of names and values`);
    if (e.header !== undefined && !(isObject(e.header) && Object.values(e.header).every((v) => typeof v === "string"))) bad(`"${where}.expect.header" must have a text for each name`);
    if (e.has !== undefined && !(Array.isArray(e.has) && e.has.every((v: unknown) => typeof v === "string"))) bad(`"${where}.expect.has" must be a list of names`);
    return {
      method: (methods[0] ?? "get").toUpperCase(), path: word(r[methods[0] ?? "get"], `${where}.${methods[0] ?? "get"}`, /^\/\S*$/),
      ...(r.json !== undefined && { json: r.json }), ...(r.form !== undefined && { form: r.form }),
      expect: { status: 200, ...e },
    };
  };

  const list: unknown[] = Array.isArray(top.visitors) ? top.visitors : [];
  if (list.length === 0) bad(`"visitors" must be a list of the requests that pretend visitors send`);
  const visitors: Visitor[] = list.map((v, n) => {
    const visitor = { name: word(isObject(v) ? v.name : undefined, `visitors[${n + 1}].name`, /^[A-Za-z][A-Za-z0-9-]{0,29}$/), ...request(v, `visitors[${n + 1}]`, ["name", "share"]) };
    if (isObject(v) && !(isObject(v.expect) && v.expect.status !== undefined)) bad(`visitors[${n + 1}] needs "expect" with a "status". Without it, a wrong answer would count as right`);
    return visitor;
  });
  const names = visitors.map((v) => v.name);
  if (new Set(names).size < names.length) bad(`two visitors have the same name`);
  let order: string[] = [];
  if (top.order !== undefined) {
    order = Array.isArray(top.order) ? top.order.map(String) : [];
    if (order.length === 0 || order.some((n) => !names.includes(n)) || names.some((n) => !order.includes(n))) bad(`"order" must be a list with every visitor's name`);
    if (list.some((v) => isObject(v) && v.share !== undefined)) bad(`use "order" or a "share" for each visitor, not both`);
  } else {
    const shares = list.map((v, n) => ({ name: names[n]!, share: isObject(v) ? v.share : 0 }));
    if (shares.some((s) => !Number.isInteger(s.share) || s.share < 1 || s.share > 100)) bad(`each visitor needs a "share", a whole number from 1 to 100`);
    else if (shares.length > 0) order = spread(shares);
  }

  let marker: Marker | null = null;
  if (top.marker !== undefined) {
    const m = known(top.marker, "marker", ["save", "read"]);
    const s = isObject(m.save) ? m.save : (bad(`"marker.save" is missing`), {});
    const save = s.command !== undefined
      ? (known(s, "marker.save", ["in", "command"]), { in: word(s.in, "marker.save.in", /^(deployment|statefulset)\/[a-z0-9.-]+$/), command: Array.isArray(s.command) ? s.command.map(String) : (bad(`"marker.save.command" must be a list`), []) })
      : { request: request(s, "marker.save", ["id"]), id: word(s.id, "marker.save.id") };
    if ("request" in save && save.request && s.expect === undefined) save.request.expect = { status: 0 }; // Any answer from 200 to 299.
    marker = { save: save as Marker["save"], read: request(m.read, "marker.read") };
  }
  const usesMarker = JSON.stringify(visitors).includes("{marker}");
  if (usesMarker && !marker) bad(`a visitor uses {marker}, but there is no "marker"`);

  const listed: unknown[] = Array.isArray(top.settings) ? top.settings : [];
  if (listed.length === 0) bad(`"settings" must be a list of the lines to test`);
  const settings = listed.map((v, n): ProjectSetting => {
    const where = `settings[${n + 1}]`;
    const s = known(v, where, ["name", "value", "line", "failures", "testedWhen", "appDefault", "shopKind"]);
    const setting = word(s.name, `${where}.name`, /^[a-z][a-z0-9-]{0,39}$/);
    if (["normal", "overall"].includes(setting)) bad(`${where}: "${setting}" cannot be a name`);
    if ((s.value === undefined) === (s.line === undefined)) bad(`${where} needs "value" (its place in the chart's values) or "line" (its place in the final YAML), and not both`);
    const failures: unknown[] = s.failures === undefined ? [] : Array.isArray(s.failures) ? s.failures : [s.failures];
    for (const f of failures) {
      if (!APP_FAILURES.includes(f as AppFailure)) bad(`${where}: unknown failure "${f}". Use: gentle, crash, freeze`);
      else if (f === "stall" && !isShop) bad(`${where}: the database stall works only in ConfigJury's own sample shop. Use: gentle, crash, freeze`);
    }
    const t = s.testedWhen === undefined ? null : known(s.testedWhen, `${where}.testedWhen`, ["sent", "correct"]);
    if (t && ((t.sent === undefined) === (t.correct === undefined) || ![t.sent ?? t.correct].flat().every((x: unknown) => names.includes(String(x))))) bad(`${where}.testedWhen needs "sent" or "correct", with a list of visitors' names`);
    if ((s.shopKind !== undefined || s.appDefault !== undefined) && !isShop) bad(`${where}: "shopKind" and "appDefault" are only for the sample shop`);
    return {
      name: setting, value: s.value === undefined ? null : word(s.value, `${where}.value`, /^[A-Za-z][\w-]*(\.[A-Za-z][\w-]*)*$/),
      line: s.line === undefined ? null : word(s.line, `${where}.line`, /^(replicas|readinessProbe|livenessProbe|resources\.limits\.(memory|cpu)|env\.[A-Za-z_][A-Za-z0-9_]*)$/),
      failures: APP_FAILURES.filter((f) => failures.includes(f)), testedWhen: t, appDefault: s.appDefault, shopKind: s.shopKind ?? null,
    };
  });
  if (new Set(settings.map((s) => s.name)).size < settings.length) bad("two settings have the same name");

  if (problems.length > 0) throw new Error(`${path.relative(process.cwd(), file)} has ${problems.length === 1 ? "a problem" : `${problems.length} problems`}:\n  - ${problems.join("\n  - ")}`);
  return { name, title: typeof top.title === "string" ? top.title : name, folder, chart, valuesFiles, image, release, app, secrets, visitors, order, marker, settings, isShop };
}

export async function loadProject(name: string): Promise<Project> {
  if (!PROJECT_NAME.test(name)) throw new Error(`"${name}" is not a project name. Use a-z, 0-9 and "-"`);
  const folder = path.join(PROJECTS, name);
  const text = await readFile(path.join(folder, "configjury.yaml"), "utf8").catch(() => {
    throw new Error(`There is no projects/${name}/configjury.yaml. To make one: pnpm run app init ${name} --chart <folder>`);
  });
  return readProject(text, folder);
}

/** The names of all projects. The sample shop comes first. */
export async function projectNames(): Promise<string[]> {
  const found = await readdir(PROJECTS, { withFileTypes: true }).catch(() => []);
  const names = [];
  for (const e of found) if (e.isDirectory() && PROJECT_NAME.test(e.name) && (await stat(path.join(PROJECTS, e.name, "configjury.yaml")).catch(() => null))) names.push(e.name);
  return names.sort((a, b) => Number(b === SHOP) - Number(a === SHOP) || (a < b ? -1 : 1));
}

/** Test values come from the environment, or from the project's own .env, which Git ignores. */
export function testValues(project: Project): Record<string, string | undefined> {
  let file: Record<string, string | undefined> = {};
  try {
    file = parseEnv(readFileSync(path.join(project.folder, ".env"), "utf8"));
  } catch {} // Most projects have none.
  return { ...file, ...process.env };
}
export function missingValues(project: Project): string[] {
  const values = testValues(project);
  return [...new Set(Object.values(project.secrets).flatMap((s) => Object.values(s)).flatMap((v) => (v !== "random" && !values[v.env] ? [v.env] : [])))];
}

/** Checksum of everything in the project's folder and its chart, but never of the secret values. */
export async function projectFiles(project: Project): Promise<Record<string, string>> {
  const places = [project.folder, ...("path" in project.chart ? [project.chart.path] : []), ...project.valuesFiles];
  return filesIn(places);
}

/** Path from the main folder -> checksum, for every file in these places. */
async function filesIn(places: string[]): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  const add = async (place: string): Promise<void> => {
    if (path.basename(place) === ".env") return;
    const info = await stat(place);
    if (info.isDirectory()) {
      if (["node_modules", ".git", "__pycache__", ".venv"].includes(path.basename(place))) return;
      for (const e of (await readdir(place)).sort()) await add(path.join(place, e));
    } else files[path.relative(ROOT, place)] = createHash("sha256").update(await readFile(place)).digest("hex");
  };
  for (const place of places) await add(place);
  return Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1)));
}
/** What the Dockerfile copies into the image. null: the image is downloaded, not built. */
export async function imageFiles({ image }: Project): Promise<Record<string, string> | null> {
  if ("pull" in image) return null;
  const dockerfile = image.dockerfile ?? path.join(image.build, "Dockerfile");
  const text = (await readFile(dockerfile, "utf8")).replace(/\\\r?\n/g, " ");
  const places = [dockerfile];
  for (const [, rest] of text.matchAll(/^\s*(?:COPY|ADD)\s+(.+)$/gim)) {
    if (/--from=/.test(rest!)) continue; // From another stage, not from this computer.
    const words = rest!.trim().startsWith("[") ? (JSON.parse(rest!) as string[]) : rest!.trim().split(/\s+/).filter((w) => !w.startsWith("--"));
    for (const word of words.slice(0, -1)) {
      if (/^https?:/.test(word)) continue;
      // For "src/*.py", the whole folder counts. That can only find too much, never too little.
      const wild = word.search(/[*?[]/);
      places.push(path.join(image.build, wild === -1 ? word : path.dirname(`${word.slice(0, wild)}x`)));
    }
  }
  return filesIn(places);
}
export const checksumOf = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
