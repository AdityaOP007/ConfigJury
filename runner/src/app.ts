// Talks to one copy of an app: its secrets, its marker and single requests.
import { randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { kubectl, portForward } from "../../scripts/lib.mjs";
import { missingValues, testValues, type AppRequest, type Expect, type Project } from "./project.ts";

/** Puts names such as {marker} and {run} into all texts. */
export function withNames<T>(value: T, names: Record<string, string>): T {
  if (typeof value === "string") return value.replaceAll(/\{(marker|run)\}/g, (all, name) => names[name] ?? all) as T;
  if (Array.isArray(value)) return value.map((v) => withNames(v, names)) as T;
  if (typeof value === "object" && value !== null) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, withNames(v, names)])) as T;
  return value;
}

/** Creates the app's Secrets in its own namespace, and returns their values, so that they can be hidden. */
export async function createSecrets(project: Project, namespace: string): Promise<string[]> {
  const missing = missingValues(project);
  if (missing.length > 0) throw new Error(`${project.name} needs test values for ${missing.join(", ")}. Set them in the environment, or in projects/${project.name}/.env`);
  const values = testValues(project);
  const all: string[] = [];
  for (const [name, entries] of Object.entries(project.secrets)) {
    const stringData = Object.fromEntries(Object.entries(entries).map(([key, from]) => [key, from === "random" ? randomBytes(24).toString("hex") : values[from.env]!]));
    all.push(...Object.values(stringData));
    // Sent through standard input, so it never appears in a file or a process list.
    await kubectl(["create", "-f", "-"], { input: JSON.stringify({ apiVersion: "v1", kind: "Secret", metadata: { name, namespace }, stringData }) });
  }
  return all;
}

/** Hides secret values in everything that is saved. Very short ones would also hide ordinary text. */
export function maskFor(secrets: string[]): (text: string) => string {
  const long = [...new Set(secrets.flatMap((s) => [s, Buffer.from(s).toString("base64")]))].filter((s) => s.length >= 6).sort((a, b) => b.length - a.length);
  return (text) => long.reduce((t, s) => t.replaceAll(s, "(secret)"), text);
}

export interface Answer { status: number; text: string; body: unknown; headers: Headers }

/** Asks one pod directly. kubectl may otherwise choose a frozen one. */
export async function send(namespace: string, pod: string, port: number, { method, path, json, form }: AppRequest): Promise<Answer> {
  const forward: any = await portForward(namespace, `pod/${pod}`, port);
  try {
    const response = await fetch(`${forward.url}${path}`, {
      method, redirect: "manual", signal: AbortSignal.timeout(10_000),
      ...(json !== undefined && { body: JSON.stringify(json), headers: { "Content-Type": "application/json" } }), ...(form && { body: new URLSearchParams(form) }),
    });
    const text = await response.text();
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {} // Not every answer is JSON.
    return { status: response.status, text, body, headers: response.headers };
  } finally {
    forward.stop();
  }
}

const find = (body: any, path: string) => path.split(".").reduce((at, key) => at?.[key], body);

/** The same check as in visitors.js. Status 0 stands for any answer from 200 to 299. */
export function isRight({ status, text, body, headers }: Answer, expect: Expect): boolean {
  if (expect.status === 0 ? status < 200 || status > 299 : status !== expect.status) return false;
  if (expect.contains !== undefined && !text.includes(expect.contains)) return false;
  if (Object.entries(expect.header ?? {}).some(([name, part]) => !headers.get(name)?.includes(part))) return false;
  if ((expect.has ?? []).some((path) => [undefined, null, ""].includes(find(body, path)))) return false;
  return Object.entries(expect.json ?? {}).every(([path, value]) => isDeepStrictEqual(find(body, path), value));
}
