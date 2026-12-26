// Reads saved results and puts them in the shape the website needs.
// It never works out a verdict: every verdict comes from the "verdicts" table.
import type { Query } from "./database.ts";
import { notes, readSettingsFile, VALUES_FILE, type SettingInFile } from "./files.ts";
import type {
  BatchesAnswer, BatchSummary, Failure, FailureTest, Round, RunAnswer, RunSide, SavedOverall,
  SettingAnswer, SettingsAnswer, SettingSummary, Shown, Verdict,
} from "./types.ts";

const FAILURES: Failure[] = ["gentle", "crash", "freeze", "stall"];

/** One verdict if all batches saved the same one. It never picks a winner. */
export function agreed(verdicts: Verdict[]): Shown {
  const [first] = verdicts;
  if (first === undefined) return "UNPROVEN"; // No verdict run: the reason is in notes.json.
  return verdicts.every((v) => v === first) ? first : "BATCHES DISAGREE";
}

function summary(setting: SettingInFile, verdicts: Verdict[]): SettingSummary {
  const note = notes.settings[setting.name];
  if (!note) throw new Error(`notes.json has nothing about ${setting.name}`);
  if (verdicts.length === 0 && !note.untested) throw new Error(`${setting.name} has no saved verdict and no reason for that`);
  return { ...setting, verdict: agreed(verdicts), summary: note.summary };
}

// Practice rounds never get a verdict, so they are not in this table.
export async function allSettings(query: Query): Promise<SettingsAnswer> {
  const file = readSettingsFile();
  const [saved, [time]] = await Promise.all([
    query<{ setting: string; verdict: Verdict }>("SELECT setting, verdict FROM verdicts WHERE failure = 'overall' ORDER BY batch_id"),
    query<{ first: Date | null; last: Date | null }>("SELECT min(started_at) AS first, max(started_at) AS last FROM runs WHERE batch_id IN (SELECT batch_id FROM verdicts)"),
  ]);
  return {
    file: { path: VALUES_FILE, lines: file.lines, sameAsTested: file.sameAsTested },
    // Without a single saved verdict there is nothing to show. The website has a screen for that.
    settings: saved.length === 0 ? [] : file.settings.map((s) => summary(s, saved.filter((v) => v.setting === s.name).map((v) => v.verdict))),
    testedFrom: time?.first?.toISOString() ?? "",
    testedTo: time?.last?.toISOString() ?? "",
  };
}

interface SavedPair {
  round: number; momentMs: number; normal: number; changed: number; extra: number; tested: boolean;
  normalRun: string; changedRun: string; normalRecovered?: boolean | null; changedRecovered?: boolean | null;
}
interface VerdictRow {
  batch_id: string; failure: Failure | "overall"; verdict: Verdict; reason: string; rules_version: number; started_at: Date;
  evidence: { pairs?: SavedPair[]; tested?: number; worse?: number; lost?: number };
}
interface RunRow { id: string; ready_again_seconds: number | null; noisy: string | null; used: string | null; evidence: string | null }

export async function oneSetting(query: Query, name: string): Promise<SettingAnswer | null> {
  const file = readSettingsFile();
  const setting = file.settings.find((s) => s.name === name);
  if (!setting) return null;
  const [rows, runRows] = await Promise.all([
    query<VerdictRow>(
      `SELECT v.batch_id, v.failure, v.verdict, v.reason, v.rules_version, v.evidence, b.started_at
       FROM verdicts v JOIN batches b ON b.id = v.batch_id WHERE v.setting = $1 ORDER BY b.started_at`, [name]),
    query<RunRow>(
      `SELECT r.id, r.ready_again_seconds, r.noisy, u.used, u.evidence FROM runs r
       LEFT JOIN setting_usage u ON u.run_id = r.id AND u.setting = $1
       WHERE r.batch_id IN (SELECT batch_id FROM verdicts WHERE setting = $1) AND (r.removed_setting IS NULL OR r.removed_setting = $1)`, [name]),
  ]);
  const runs = new Map(runRows.map((r) => [r.id, r]));
  const note = notes.settings[name]!;
  const overallRows = rows.filter((r) => r.failure === "overall");

  const side = (run: string, affected: number, recovered: boolean | null | undefined): RunSide => ({
    run, affected, recovered: recovered ?? null,
    readyAgainSeconds: runs.get(run)?.ready_again_seconds ?? null,
    noisy: runs.get(run)?.noisy ?? null,
    slipped: notes.slippedRuns[run]?.text ?? null,
  });

  const tests = FAILURES.flatMap((failure): FailureTest[] => {
    const saved = rows.filter((r) => r.failure === failure);
    const [first] = saved;
    if (!first) return [];
    const limits = saved.map((r) => notes.limits[r.rules_version]?.[failure]);
    const [limit] = limits;
    if (limit === undefined || limits.some((l) => l !== limit)) throw new Error(`no single limit for ${failure}`);
    return [{
      failure, limit, limitSource: notes.limits[first.rules_version]!.source,
      verdict: agreed(saved.map((r) => r.verdict)),
      ...notes.failures[failure],
      proof: note.proof ?? "",
      batches: saved.map((r) => {
        const pairs = [...(r.evidence.pairs ?? [])].sort((a, b) => a.round - b.round);
        return {
          batch: r.batch_id, verdict: r.verdict, reason: r.reason,
          tested: r.evidence.tested ?? 0, worse: r.evidence.worse ?? 0, lostRecovery: r.evidence.lost ?? null,
          proofExample: runs.get(pairs[0]?.normalRun ?? "")?.evidence ?? "",
          rounds: pairs.map((p): Round => ({
            round: p.round, momentMs: p.momentMs, extra: p.extra, tested: p.tested,
            normal: side(p.normalRun, p.normal, p.normalRecovered),
            changed: side(p.changedRun, p.changed, p.changedRecovered),
          })),
        };
      }),
    }];
  });

  return {
    ...summary(setting, overallRows.map((r) => r.verdict)),
    removed: file.lines.slice(setting.firstLine - 1, setting.lastLine),
    explanation: note.explanation,
    untested: overallRows.length === 0 ? (note.untested ?? null) : null,
    overall: overallRows.map((o): SavedOverall => ({
      batch: o.batch_id, startedAt: o.started_at.toISOString(), rulesVersion: o.rules_version, verdict: o.verdict,
      phase: notes.batches[o.batch_id]?.phase ?? "Unknown phase", report: notes.batches[o.batch_id]?.report ?? "",
      failures: FAILURES.flatMap((failure) => rows.filter((r) => r.batch_id === o.batch_id && r.failure === failure)
        .map((r) => ({ failure, verdict: r.verdict, reason: r.reason }))),
    })),
    tests,
    notShown: note.notShown,
  };
}

export async function allBatches(query: Query): Promise<BatchesAnswer> {
  const rows = await query<{
    id: string; started_at: Date; practice: boolean | null; seed: string | null; rules_version: number | null; rules_checksum: string | null;
    inputs: string | null; planned: number | null; judged: boolean; runs: number; valid: number; noisy: number; markers: number;
  }>(`
    SELECT b.id, b.started_at, (b.plan->>'practice')::boolean AS practice, b.plan->>'seed' AS seed,
      (b.plan->>'rulesVersion')::int AS rules_version, b.plan->>'rulesChecksum' AS rules_checksum, b.plan->>'inputs' AS inputs,
      jsonb_array_length(b.plan->'runs') AS planned,
      EXISTS (SELECT 1 FROM verdicts v WHERE v.batch_id = b.id) AS judged,
      count(r.id)::int AS runs,
      count(*) FILTER (WHERE r.status = 'valid')::int AS valid,
      count(*) FILTER (WHERE r.noisy IS NOT NULL)::int AS noisy,
      count(*) FILTER (WHERE r.marker_survived)::int AS markers
    FROM batches b LEFT JOIN runs r ON r.batch_id = b.id GROUP BY b.id ORDER BY b.started_at DESC, b.id`);
  return {
    batches: rows.map((b): BatchSummary => ({
      id: b.id, kind: b.judged ? "verdict" : b.practice ? "practice" : "other",
      phase: notes.batches[b.id]?.phase ?? null, startedAt: b.started_at.toISOString(),
      seed: b.seed, rulesVersion: b.rules_version, rulesChecksum: b.rules_checksum, testChecksum: b.inputs,
      planned: b.planned, runs: b.runs, valid: b.valid, noisy: b.noisy,
      slipped: notes.batches[b.id]?.slipped ?? null, markersSurvived: b.markers,
    })),
  };
}

export async function oneRun(query: Query, id: string): Promise<RunAnswer | null> {
  // The columns are named one by one. "details" also holds internal names, so it is not sent.
  const [[r], usage] = await Promise.all([
    query<any>(`SELECT id, batch_id, position, round, failure, removed_setting, status, reason, noisy, started_at, finished_at,
      planned_moment_ms, actual_moment_ms, requests, failed, slow, p50_ms, p95_ms, max_ms, ready_again_seconds, recovered, marker_survived
      FROM runs WHERE id = $1`, [id]),
    query<{ setting: string; used: string; evidence: string }>("SELECT setting, used, evidence FROM setting_usage WHERE run_id = $1 ORDER BY setting", [id]),
  ]);
  if (!r) return null;
  return {
    id: r.id, batch: r.batch_id, position: r.position, round: r.round, failure: r.failure, removedSetting: r.removed_setting,
    status: r.status, reason: r.reason, noisy: r.noisy, slipped: notes.slippedRuns[r.id]?.text ?? null,
    startedAt: r.started_at.toISOString(), finishedAt: r.finished_at?.toISOString() ?? null,
    plannedMomentMs: r.planned_moment_ms, actualMomentMs: r.actual_moment_ms,
    requests: r.requests, failed: r.failed, slow: r.slow, p50Ms: r.p50_ms, p95Ms: r.p95_ms, maxMs: r.max_ms,
    readyAgainSeconds: r.ready_again_seconds, recovered: r.recovered, markerSurvived: r.marker_survived, usage,
  };
}
