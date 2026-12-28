// Prints a verdict experiment as Markdown, and exports every run as CSV.
import { RULES, isClearlyWorse, isTooNoisy, rulesFor, type Rules } from "./verdict.ts";
import { failuresOf, nextPlace, testsOf, type Plan } from "./plan.ts";
import { affected, judgePlan, limitsOf, pairRounds, recovered, type Pair } from "./rounds.ts";
import type { RunRecord } from "./run.ts";

const TITLES = { gentle: "Gentle removal", crash: "Sudden crash", freeze: "Freeze", stall: "Database stall" };
const table = (rows: string[][]) =>
  [rows[0]!, rows[0]!.map(() => "---"), ...rows.slice(1)].map((row) => `| ${row.join(" | ")} |`).join("\n");

export const isFinished = (plan: Plan, records: RunRecord[]) => nextPlace(plan, records) === null;

function secondCell(p: Pair, rules: Rules): string {
  if (typeof p.second !== "number") return "missing";
  const extra = p.secondExtra ?? null;
  const text = extra === null ? `${p.second} (no normal copy)` : `${p.second} (${extra >= 0 ? "+" : ""}${extra})`;
  return `${isTooNoisy(p, rules) ? `**${text}**` : text}${p.secondRecovered === false ? " NR" : ""}${p.secondNoisy ? " \\*" : ""}`;
}

export function verdictReport(plan: Plan, records: RunRecord[], version: number = plan.rulesVersion, standIn: string | null = null): string {
  const VERDICT_FAILURES = failuresOf(plan);
  const parts: string[] = [];
  if (plan.practice) parts.push("**Practice rounds. They are never used for a verdict.**\n");
  else if (!isFinished(plan, records)) parts.push("**This batch is not finished, so there is no verdict yet.**\n");
  else {
    const results = judgePlan(plan, records, version, standIn);
    parts.push(table([
      ["Setting", "Overall", ...VERDICT_FAILURES.map((f) => TITLES[f])],
      ...results.map((r) => [r.setting, `**${r.overall.verdict}**`, ...VERDICT_FAILURES.map((f) => {
        if (!r.failures[f]) return "not tested with it";
        const { verdict, reason } = r.failures[f].judgement;
        return `${verdict} (${reason})`;
      })]),
    ]), "");
  }
  for (const failure of VERDICT_FAILURES) {
    const settings = testsOf(plan)[failure]!;
    const rules = rulesFor(version, failure, limitsOf(plan));
    const columns = settings.map((setting) => pairRounds(plan, records, setting, failure, version, standIn));
    parts.push(`### ${TITLES[failure]}: affected requests in every round\n`);
    parts.push(`In brackets: the difference from the ${version >= 4 ? "first normal copy, and for the changed copy its effect: the difference from the higher of the two normal copies" : "normal copy of the same round"}. Bold: clearly worse, or, for the second normal copy, too different. \\*: a noisy run.` + ` The limit is ${rules.clearlyWorse}.` + (version >= 2 ? " NR: not all copies were ready at the end." : "") + (version >= 4 ? " A round marked \"original\" was noisy. It is only shown: its repeat below it is used." : "") + "\n");
    parts.push(table([
      ["Round", "Moment (ms)", "Normal copy", ...(version >= 3 ? ["Second normal copy"] : []), ...settings.map((s) => `${s} removed`)],
      ...columns[0]!.flatMap((pair, i) => (pair.original ? [true, false] : [false]).map((old) => {
        const first = old ? pair.original! : pair;
        return [
        `${first.round}${old ? ", original" : pair.original ? ", repeat" : ""}`, String(first.momentMs), `${first.normal ?? "missing"}${version >= 2 && first.normalRecovered === false ? " NR" : ""}`,
        ...(version >= 3 ? [secondCell(first, rules)] : []),
        ...columns.map((pairs) => {
          const p = old ? pairs[i]!.original! : pairs[i]!;
          if (p.extra === null) return p.changed === null ? "missing" : `${p.changed} (no normal copy)`;
          const text = `${p.changed} (${p.extra >= 0 ? "+" : ""}${p.extra})`;
          return `${isClearlyWorse(p, rules) ? `**${text}**` : text}${version >= 2 && p.changedRecovered === false ? " NR" : ""}${p.noisy ? " \\*" : ""}${p.tested ? "" : " not tested"}`;
        }),
      ];
      })),
    ]), "");
  }

  if (version >= 4 && !plan.practice) parts.push(repeatedRounds(plan, records));
  const count = (test: (r: RunRecord) => boolean) => records.filter(test).length;
  const valid = records.filter((r) => r.status === "valid");
  const errors = valid.map((r) => Math.abs((r.actualMomentMs ?? 0) - (r.plannedMomentMs ?? 0)));
  parts.push("### Quality of the runs\n",
    `- Planned: ${plan.runs.length}. Done, with all attempts: ${records.length}`,
    `- Valid: ${valid.length}. Invalid: ${count((r) => r.status === "invalid")}. Failed: ${count((r) => r.status === "failed" && !r.interrupted)}. Interrupted: ${count((r) => Boolean(r.interrupted))}`,
    `- Noisy, but valid${version >= 4 ? "" : " and counted"}: ${valid.filter((r) => (r.noisy ?? []).length > 0).length}`,
    `- Largest distance from the planned moment: ${errors.length ? Math.max(...errors) : "-"} ms`,
    `- Requests that k6 could not send: ${valid.reduce((sum, r) => sum + (r.metrics?.dropped ?? 0), 0)}`,
    `- Marker lost or changed: ${count((r) => r.markerSurvived === false)}. Survived: ${count((r) => r.markerSurvived === true)}. Unknown, or no marker: ${count((r) => r.markerSurvived === null)}`,
    `- Runs with signs of data loss in the logs: ${count((r) => (r.dataLossWarnings ?? 0) > 0 || (r.tablesCreated ?? 1) !== 1)}`,
    `- Seed: \`${plan.seed}\`. Rules version: ${plan.rulesVersion}. Checksum of everything: \`${plan.inputs}\``, "");
  const notes = records.flatMap((r) => [
    ...r.reasons.map((reason) => `- ${r.id} is ${r.interrupted ? "interrupted" : r.status}: ${reason}`),
    ...(r.noisy ?? []).map((text) => `- ${r.id} is noisy: ${text}`),
    ...(r.markerSurvived === false ? [`- **${r.id}: the marker was lost or changed**`] : []),
  ]);
  if (notes.length > 0) parts.push("### Invalid, noisy and lost\n", ...notes);
  return parts.join("\n").trimEnd();
}

/** Which rounds were noisy and done again, and how long the runner waited for a quiet disk. */
function repeatedRounds(plan: Plan, records: RunRecord[]): string {
  const again = [...new Set(records.filter((r) => r.again).map((r) => r.round!))].sort((a, b) => a - b);
  const waits = records.flatMap((r) => r.diskWait ?? []);
  return ["### Noisy rounds that were repeated\n",
    `- Repeated: ${again.length === 0 ? "none" : `${again.length} (round ${again.join(", ")})`}. At most ${RULES.mostRepeats} are allowed for a verdict`,
    `- Waited for a quiet disk before ${waits.length} rounds: ${waits.reduce((sum, w) => sum + w.seconds, 0)} s in all, at most ${Math.max(0, ...waits.map((w) => w.seconds))} s. The disk did not become quiet ${waits.filter((w) => !w.quiet).length} times`, ""].join("\n");
}

const COLUMNS: [string, (r: RunRecord) => unknown][] = [
  ["batch", (r) => r.batch], ["position", (r) => r.position], ["attempt", (r) => r.attempt], ["failure", (r) => r.failure],
  ["round", (r) => r.round], ["removed_setting", (r) => r.setting ?? (r.second ? "normal (second)" : "normal")], ["status", (r) => r.status],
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

// Only for batches that have these values, so an older CSV file stays exactly the same.
const NEW_COLUMNS: typeof COLUMNS = [
  ["load_seconds", (r) => r.loadSeconds], ["recovered", recovered],
  ["victim_restarts", (r) => r.freeze?.restarts], ["times_seen_stopped", (r) => r.freeze?.stoppedSamples],
  ["left_service_after_s", (r) => r.freeze?.leftServiceAfter], ["lock_seconds", (r) => r.stall && ((r.stall.releasedAt - r.stall.lockedAt) / 1000).toFixed(2)],
  ["liveness_acted", (r) => r.usage?.["liveness-probe"]?.used], ["readiness_acted", (r) => r.usage?.["readiness-probe"]?.used],
  ["pool_waits", (r) => r.situations?.["db-pool-size"]?.happened], ["timeout_reached", (r) => r.situations?.["request-timeout"]?.happened],
];

// From rules version 4 on.
const REPEAT_COLUMNS: typeof COLUMNS = [["round_repeated", (r) => Boolean(r.again)], ["waited_for_disk_s", (r) => r.diskWait?.seconds], ["disk_was_quiet", (r) => r.diskWait?.quiet]];

export function toCsv(records: RunRecord[]): string {
  const columns = [...COLUMNS, ...(records.some((r) => r.recovered !== undefined) ? NEW_COLUMNS : []), ...(records.some((r) => r.diskWait) ? REPEAT_COLUMNS : [])];
  const rows = records.toSorted((a, b) => a.position - b.position || Number(a.again ?? false) - Number(b.again ?? false) || (a.attempt ?? 1) - (b.attempt ?? 1));
  return [columns.map(([name]) => name).join(","), ...rows.map((r) => columns.map(([, get]) => cell(get(r))).join(","))].join("\n") + "\n";
}
