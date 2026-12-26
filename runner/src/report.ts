// Prints a batch as Markdown tables. It shows differences and gives no verdict.
import { FAILURES } from "./failures.ts";
import type { RunRecord } from "./run.ts";

const TITLES = { none: "No failure", gentle: "Gentle removal", crash: "Sudden crash", freeze: "Freeze", stall: "Database stall" };

function number(value: number | null | undefined, normal: number | null | undefined, digits = 0): string {
  if (value === null || value === undefined) return "-";
  const text = value.toFixed(digits);
  if (normal === null || normal === undefined) return text;
  const difference = (Number(text) - Number(normal.toFixed(digits))).toFixed(digits);
  return Number(difference) === 0 ? text : `${text} (${Number(difference) > 0 ? "+" : ""}${difference})`;
}

const table = (rows: string[][]) =>
  [rows[0]!, rows[0]!.map(() => "---"), ...rows.slice(1)].map((row) => `| ${row.join(" | ")} |`).join("\n");

export function report(records: RunRecord[]): string {
  const parts: string[] = [];
  for (const failure of FAILURES) {
    const runs = records.filter((r) => r.failure === failure);
    if (runs.length === 0) continue;
    const normal = runs.find((r) => r.setting === null && r.status === "valid") ?? runs.find((r) => r.setting === null);
    const base = normal?.status === "valid" ? normal : undefined;

    parts.push(`### ${TITLES[failure]}\n`);
    if (failure === "gentle") {
      parts.push("**Timing-sensitive:** after a gentle removal, a few hundredths of a second decide whether there is an outage. One run cannot settle any row here.\n");
    }
    parts.push("In brackets: the difference from the normal copy. One run per row, so small differences can be chance.\n");
    const header = ["Removed setting", "Requests", "Failed", "Slow", "Dropped", "p50 ms", "p95 ms", "p99 ms", "Max ms", "Users affected for (s)"];
    if (failure !== "none") header.push("All copies ready again (s)");
    if (failure === "crash") header.push("Exit code, restarts");
    header.push("Marker order survived", "Run");
    parts.push(table([header, ...runs.map((r) => {
      const [m, b] = [r.metrics, r === normal ? undefined : base?.metrics];
      const row = [
        r.setting ?? "**nothing (normal)**", number(m?.requests, null), number(m?.failed, b?.failed), number(m?.slow, b?.slow),
        number(m?.dropped, b?.dropped), number(m?.p50, b?.p50, 1), number(m?.p95, b?.p95, 1), number(m?.p99, b?.p99, 1),
        number(m?.max, b?.max, 1), m && m.failed + m.slow === 0 ? "nobody" : number(m?.affectedSeconds, null, 2),
      ];
      if (failure !== "none") row.push(number(r.readyAgainSeconds, r === normal ? null : base?.readyAgainSeconds, 2));
      if (failure === "crash") row.push(r.crash ? `${r.crash.exitCode}, ${r.crash.restarts}` : "-");
      row.push(
        r.markerSurvived === null ? "unknown" : r.markerSurvived ? "yes" : "NO",
        `${r.status}${r.repeat ? ", repeat" : ""}${failure === "gentle" ? ", **timing-sensitive**" : ""}`,
      );
      return row;
    })]));

    parts.push("\nWas each setting really used?\n");
    const names = Object.keys(normal?.usage ?? {});
    parts.push(table([["Setting", "In the normal copy", "Evidence", "Used in the other runs that had it"], ...names.map((name) => {
      const usage = normal!.usage![name]!;
      const others = runs.filter((r) => r !== normal && r.usage && r.usage[name]?.used !== "removed");
      const unknown = others.filter((r) => r.usage![name]!.used === "unknown").length;
      const count = `${others.filter((r) => r.usage![name]!.used === "used").length} of ${others.length}`;
      return [name, usage.used, usage.evidence, unknown ? `${count} (${unknown} unknown)` : count];
    })]));
    parts.push("");
  }

  const notes = records.flatMap((r) => [
    ...r.reasons.map((reason) => `- ${r.id} is ${r.status}: ${reason}`),
    ...((r.dataLossWarnings ?? 0) > 0 || (r.tablesCreated ?? 1) !== 1 ? [`- ${r.id}: DATA LOSS signs (tables created ${r.tablesCreated} times, ${r.dataLossWarnings} warnings)`] : []),
    ...Object.entries(r.metrics?.failureReasons ?? {}).map(([reason, count]) => `- ${r.id}: ${count} x ${reason}`),
  ]);
  if (notes.length > 0) parts.push("### Failures and problems\n", ...notes, "");
  parts.push("\"Not used\" means this test never put the setting to work. It does not mean the setting is not needed.");
  return parts.join("\n");
}
