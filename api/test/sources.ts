// Reads the numbers a second time, from the CSV files and the written reports,
// so that the tests do not compare the API with itself.
import { readFileSync } from "node:fs";
import path from "node:path";

export const ROOT = path.join(import.meta.dirname, "../..");
export const text = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
export const BATCHES = ["20261225T155003", "20261225T181735", "20261226T082015", "20261226T105414"];

export type Line = Record<string, string>;
export const csv = (batch: string): Line[] => {
  const [head, ...rows] = text(`runner/evidence/${batch}.csv`).trim().split("\n").map((l) => l.split(","));
  return rows.map((r) => Object.fromEntries(head!.map((h, i) => [h, r[i]!])));
};
export const csvRun = (batch: string, failure: string, round: number, setting: string): Line => {
  const found = csv(batch).filter((l) => l.failure === failure && +l.round! === round && l.removed_setting === setting && l.status === "valid");
  if (found.length !== 1) throw new Error(`${batch} ${failure} ${round} ${setting}: ${found.length} runs`);
  return found[0]!;
};

/** The rows of the table below a heading of a report. */
export function reportTable(file: string, heading: string): string[][] {
  const after = text(file).split(`${heading}\n`)[1];
  if (!after) throw new Error(`${file} has no "${heading}"`);
  const lines = after.split("\n");
  const start = lines.findIndex((l) => l.startsWith("|"));
  const end = lines.findIndex((l, i) => i > start && !l.startsWith("|"));
  return lines.slice(start + 2, end).map((l) => l.split("|").slice(1, -1).map((c) => c.trim()));
}
/** "**358 (+266)** \*" becomes 358 and 266. */
export const cell = (c: string) => {
  const [, affected, extra] = /(\d+)(?: \(([+-]\d+)\))?/.exec(c)!;
  return { affected: Number(affected), extra: extra === undefined ? null : Number(extra), noisy: c.includes("\\*"), lost: c.includes("NR") };
};
export const ROUND_TABLES = [
  { file: "runner/REPORT-3A.md", heading: "### Gentle removal", failure: "gentle", batches: BATCHES.slice(0, 2), settings: ["replicas", "control-orders-enabled", "control-unused"] },
  { file: "runner/REPORT-3A.md", heading: "### Sudden crash", failure: "crash", batches: BATCHES.slice(0, 2), settings: ["replicas", "control-orders-enabled", "control-unused"] },
  { file: "runner/REPORT-3B.md", heading: "### Freeze", failure: "freeze", batches: BATCHES.slice(2), settings: ["liveness-probe", "readiness-probe", "control-unused"] },
  { file: "runner/REPORT-3B.md", heading: "### Database stall", failure: "stall", batches: BATCHES.slice(2), settings: ["db-pool-size", "request-timeout", "control-unused"] },
];
/** The final table of Phase 3B, with the names used in the code. */
export function reportVerdicts(): Map<string, string> {
  const names: Record<string, string> = {
    "Liveness probe": "liveness-probe", "Readiness probe": "readiness-probe", "`replicas`": "replicas", "`CONTROL_ORDERS_ENABLED`": "control-orders-enabled",
    "`DB_POOL_SIZE`": "db-pool-size", "`REQUEST_TIMEOUT_MS`": "request-timeout", "`CONTROL_UNUSED`": "control-unused", "Memory limit": "memory-limit", "CPU limit": "cpu-limit",
  };
  return new Map(reportTable("runner/REPORT-3B.md", "## All 9 settings").map(([name, verdict]) => [names[name!]!, verdict!.replaceAll("*", "")]));
}

/** The tests of suggestions remove a line that repeats the app's default. After a merged suggestion one of these is gone. */
const valuesLines = text("sample-app/chart/values.yaml").split("\n");
export const REPEATS = [{ setting: "db-pool-size", key: "dbPoolSize", value: 10 }, { setting: "request-timeout", key: "requestTimeoutMs", value: 5000 }]
  .map((r) => ({ ...r, code: `  ${r.key}: ${r.value}`, line: valuesLines.indexOf(`  ${r.key}: ${r.value}`) + 1 }));
export const LINE = REPEATS.find((r) => r.line > 0)!;
