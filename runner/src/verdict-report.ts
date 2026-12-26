// Prints a verdict experiment as Markdown, and exports every run as CSV.
import { isClearlyWorse } from "./verdict.ts";
import { VERDICT_FAILURES, nextAttempt, type Plan } from "./plan.ts";
import { affected, judgePlan, pairRounds } from "./rounds.ts";
import type { RunRecord } from "./run.ts";

const TITLES = { gentle: "Gentle removal", crash: "Sudden crash" };
const table = (rows: string[][]) =>
  [rows[0]!, rows[0]!.map(() => "---"), ...rows.slice(1)].map((row) => `| ${row.join(" | ")} |`).join("\n");

export const attemptsAt = (records: RunRecord[], position: number) => records.filter((r) => r.position === position);
export const isFinished = (plan: Plan, records: RunRecord[]) =>
  plan.runs.every((run) => nextAttempt(attemptsAt(records, run.position)) === null);

export function verdictReport(plan: Plan, records: RunRecord[]): string {
  const parts: string[] = [];
  if (plan.practice) parts.push("**Practice rounds. They are never used for a verdict.**\n");
  else if (!isFinished(plan, records)) parts.push("**This batch is not finished, so there is no verdict yet.**\n");
  else {
    const results = judgePlan(plan, records);
    parts.push(table([
      ["Setting", "Overall", ...VERDICT_FAILURES.map((f) => TITLES[f])],
      ...results.map((r) => [r.setting, `**${r.overall.verdict}**`, ...VERDICT_FAILURES.map((f) => {
        const { verdict, reason } = r.failures[f].judgement;
        return `${verdict} (${reason})`;
      })]),
    ]), "");
  }
  for (const failure of VERDICT_FAILURES) {
    const columns = plan.settings.map((setting) => pairRounds(plan, records, setting, failure));
    parts.push(`### ${TITLES[failure]}: affected requests in every round\n`);
    parts.push("In brackets: the difference from the normal copy of the same round. Bold: clearly worse. \\*: a noisy run.\n");
    parts.push(table([
      ["Round", "Moment (ms)", "Normal copy", ...plan.settings.map((s) => `${s} removed`)],
      ...columns[0]!.map((first, i) => [
        String(first.round), String(first.momentMs), String(first.normal ?? "missing"),
        ...columns.map((pairs) => {
          const p = pairs[i]!;
          if (p.extra === null) return p.changed === null ? "missing" : `${p.changed} (no normal copy)`;
          const text = `${p.changed} (${p.extra >= 0 ? "+" : ""}${p.extra})`;
          return `${isClearlyWorse(p) ? `**${text}**` : text}${p.noisy ? " \\*" : ""}${p.tested ? "" : " not tested"}`;
        }),
      ]),
    ]), "");
  }

  const count = (test: (r: RunRecord) => boolean) => records.filter(test).length;
  const valid = records.filter((r) => r.status === "valid");
  const errors = valid.map((r) => Math.abs((r.actualMomentMs ?? 0) - (r.plannedMomentMs ?? 0)));
  parts.push("### Quality of the runs\n",
    `- Planned: ${plan.runs.length}. Done, with all attempts: ${records.length}`,
    `- Valid: ${valid.length}. Invalid: ${count((r) => r.status === "invalid")}. Failed: ${count((r) => r.status === "failed" && !r.interrupted)}. Interrupted: ${count((r) => Boolean(r.interrupted))}`,
    `- Noisy, but valid and counted: ${valid.filter((r) => (r.noisy ?? []).length > 0).length}`,
    `- Largest distance from the planned moment: ${errors.length ? Math.max(...errors) : "-"} ms`,
    `- Requests that k6 could not send: ${valid.reduce((sum, r) => sum + (r.metrics?.dropped ?? 0), 0)}`,
    `- Marker order lost or changed: ${count((r) => r.markerSurvived === false)}. Survived: ${count((r) => r.markerSurvived === true)}. Unknown: ${count((r) => r.markerSurvived === null)}`,
    `- Runs with signs of data loss in the logs: ${count((r) => (r.dataLossWarnings ?? 0) > 0 || (r.tablesCreated ?? 1) !== 1)}`,
    `- Seed: \`${plan.seed}\`. Rules version: ${plan.rulesVersion}. Checksum of everything: \`${plan.inputs}\``, "");
  const notes = records.flatMap((r) => [
    ...r.reasons.map((reason) => `- ${r.id} is ${r.interrupted ? "interrupted" : r.status}: ${reason}`),
    ...(r.noisy ?? []).map((text) => `- ${r.id} is noisy: ${text}`),
    ...(r.markerSurvived === false ? [`- **${r.id}: the marker order was lost or changed**`] : []),
  ]);
  if (notes.length > 0) parts.push("### Invalid, noisy and lost\n", ...notes);
  return parts.join("\n").trimEnd();
}

const COLUMNS: [string, (r: RunRecord) => unknown][] = [
  ["batch", (r) => r.batch], ["position", (r) => r.position], ["attempt", (r) => r.attempt], ["failure", (r) => r.failure],
  ["round", (r) => r.round], ["removed_setting", (r) => r.setting ?? "normal"], ["status", (r) => r.status],
  ["interrupted", (r) => Boolean(r.interrupted)], ["noisy", (r) => (r.noisy ?? []).join("; ")], ["reason", (r) => r.reasons.join("; ")],
  ["started_at", (r) => r.startedAt], ["planned_moment_ms", (r) => r.plannedMomentMs], ["actual_moment_ms", (r) => r.actualMomentMs],
  ["requests", (r) => r.metrics?.requests], ["failed", (r) => r.metrics?.failed], ["slow", (r) => r.metrics?.slow], ["affected", affected],
  ["not_sent", (r) => r.metrics?.dropped], ["p50_ms", (r) => r.metrics?.p50?.toFixed(1)], ["p95_ms", (r) => r.metrics?.p95?.toFixed(1)],
  ["p99_ms", (r) => r.metrics?.p99?.toFixed(1)], ["max_ms", (r) => r.metrics?.max?.toFixed(1)],
  ["affected_seconds", (r) => r.metrics?.affectedSeconds], ["ready_again_seconds", (r) => r.readyAgainSeconds],
  ["marker_survived", (r) => r.markerSurvived], ["data_loss_warnings", (r) => r.dataLossWarnings],
  ["situation_happened", (r) => r.setting === null ? "" : r.situations?.[r.setting]?.happened],
  ["exit_code", (r) => r.crash?.exitCode], ["image", (r) => r.imageTag], ["inputs", (r) => r.inputs.slice(0, 12)],
];

function cell(value: unknown): string {
  // One short line per run. Long error texts stay in the raw files.
  const text = String(value ?? "").replaceAll(/\s+/g, " ").slice(0, 200);
  return /[",]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function toCsv(records: RunRecord[]): string {
  const rows = records.toSorted((a, b) => a.position - b.position || (a.attempt ?? 1) - (b.attempt ?? 1));
  return [COLUMNS.map(([name]) => name).join(","), ...rows.map((r) => COLUMNS.map(([, get]) => cell(get(r))).join(","))].join("\n") + "\n";
}
