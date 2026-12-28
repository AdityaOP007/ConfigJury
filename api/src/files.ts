// Reads the settings file and the notes. Both are only read, never written.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { isMap, isScalar, LineCounter, parse, parseDocument, type Node } from "yaml";
import type { Failure, Sourced } from "./types.ts";

export const ROOT = path.join(import.meta.dirname, "../..");
export const VALUES_FILE = "sample-app/chart/values.yaml";
/** The settings file as it was in the tests. The verdicts belong to it, whatever happens to the real file later. */
export const TESTED_FILE = "api/tested-values.yaml";
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");

interface SettingNotes { summary: string; explanation: string; proof?: string; untested?: Sourced; cannotStart?: string; notShown: string[] }
export interface Notes {
  testedFile: { sha256: string; source: string };
  batches: Record<string, { phase: string; report: string; slipped: number | null }>;
  slippedRuns: Record<string, Sourced>;
  limits: Record<string, Partial<Record<Failure, number>> & { source: string }>;
  failures: Record<Failure, { title: string; whatHappened: string }>;
  settings: Record<string, SettingNotes>;
}
export const notes: Notes = JSON.parse(read("api/notes.json"));

export interface SettingInFile { name: string; key: string; control: boolean; firstLine: number; lastLine: number; gone: boolean }

/** The nine settings, in the order of the file, with the lines they take up. */
export function readSettingsFile() {
  const [text, today] = [read(TESTED_FILE), read(VALUES_FILE)];
  const now = parse(today);
  const counter = new LineCounter();
  const document = parseDocument(text, { lineCounter: counter });
  const lines = text.replace(/\n$/, "").split("\n");
  const list: { name: string; path: string }[] = parse(read("projects/sample-shop/configjury.yaml")).settings.map((s: { name: string; value: string }) => ({ name: s.name, path: s.value }));
  const settings = list.map(({ name, path: where }): SettingInFile => {
    let map: unknown = document.contents;
    const keys = where.split(".");
    for (const [i, key] of keys.entries()) {
      const pair = isMap(map) ? map.items.find((p) => isScalar(p.key) && p.key.value === key) : undefined;
      if (!pair) throw new Error(`${where} is not in ${TESTED_FILE}`);
      if (i < keys.length - 1) { map = pair.value; continue; }
      const firstLine = counter.linePos((pair.key as Node).range![0]).line;
      const lastLine = counter.linePos((pair.value as Node).range![1] - 1).line;
      return { name, key, control: name.startsWith("control-"), firstLine, lastLine, gone: (keys.reduce((at, k) => at?.[k], now) ?? null) === null };
    }
    throw new Error(`${where} is empty`);
  });
  const sha256 = createHash("sha256").update(today).digest("hex");
  return { lines, settings: settings.sort((a, b) => a.firstLine - b.firstLine), sameAsTested: sha256 === notes.testedFile.sha256 };
}
