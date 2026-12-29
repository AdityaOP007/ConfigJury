// Reads saved results and puts them in the shape the website needs.
// It never works out a verdict: every verdict comes from the "verdicts" table.
import path from "node:path";
import { linesOf } from "./choices.ts";
import type { Query } from "./database.ts";
import { freshnessOf } from "./freshness.ts";
import { checkedAt, projectInfo, SHOP, type Info } from "./projects.ts";
import { problemOf } from "./tests.ts";
import { notes, readSettingsFile, ROOT, VALUES_FILE, type SettingInFile } from "./files.ts";
import type {
  BatchesAnswer, BatchSummary, Failure, FailureTest, Freshness, LaterTest, ProjectAnswer, ProjectResult, ProjectTest, Round, RunAnswer, RunSide, SavedOverall,
  SettingAnswer, SettingsAnswer, SettingSummary, Shown, Verdict,
} from "./types.ts";

/** Later tests, from the website or the terminal, are kept apart, so they never change what the original batches say. */
const ORIGINAL = "batch_id NOT LIKE 'web-%' AND batch_id NOT LIKE 'hand-%'";
const isLater = (batch: string) => /^(web|hand)-/.test(batch);
/** Which later tests are shown: "saved" leaves out those from the website, because their raw files are not in Git. */
export type Later = "none" | "all" | "saved";
/** What a batch tested, for changedSince(). */
const TESTED = "b.plan->>'imageTag' AS image_tag, (b.plan->>'rulesVersion')::int AS made_by, b.plan->>'rulesChecksum' AS rules_checksum";
interface TestedRow { batch_id: string; image_tag: string | null; made_by: number | null; rules_checksum: string | null }
const freshness = (r: TestedRow, info: Info) => freshnessOf({ batch: r.batch_id, imageTag: r.image_tag, rulesVersion: r.made_by, rulesChecksum: r.rules_checksum }, info);
const shopInfo = async () => (await projectInfo(SHOP))!;
const testNumber = (batch: string) => Number(/^web-(\d+)-/.exec(batch)?.[1]) || null;
const FAILURES: Failure[] = ["gentle", "crash", "freeze", "stall"];

/** One verdict if all batches saved the same one. It never picks a winner. */
export function agreed(verdicts: Verdict[]): Shown {
  const [first] = verdicts;
  if (first === undefined) return "UNPROVEN"; // No verdict run: the reason is in notes.json.
  return verdicts.every((v) => v === first) ? first : "BATCHES DISAGREE";
}

const UP_TO_DATE: Freshness = { outdated: [], earlierRules: null };
function summary(setting: SettingInFile, saved: ({ verdict: Verdict } & Freshness)[]): SettingSummary {
  const verdicts = saved.map((s) => s.verdict);
  const note = notes.settings[setting.name];
  if (!note) throw new Error(`notes.json has nothing about ${setting.name}`);
  if (verdicts.length === 0 && !note.untested) throw new Error(`${setting.name} has no saved verdict and no reason for that`);
  const newest = saved.at(-1);
  // Out of date only if no batch behind the verdict is up to date. The newest one says why.
  return { ...setting, verdict: agreed(verdicts), summary: note.summary, ...UP_TO_DATE, ...(!saved.some((s) => s.outdated.length === 0) && newest && { outdated: newest.outdated, earlierRules: newest.earlierRules }) };
}

// Practice rounds never get a verdict, so they are not in this table.
export async function allSettings(query: Query, which: Later = "none"): Promise<SettingsAnswer> {
  const [file, info] = [readSettingsFile(), await shopInfo()];
  const [saved, [time], later] = await Promise.all([
    query<{ setting: string; verdict: Verdict } & TestedRow>(`SELECT v.batch_id, v.setting, v.verdict, ${TESTED} FROM verdicts v JOIN batches b ON b.id = v.batch_id WHERE v.failure = 'overall' AND ${ORIGINAL} ORDER BY v.batch_id`),
    query<{ first: Date | null; last: Date | null }>(`SELECT min(started_at) AS first, max(started_at) AS last FROM runs WHERE batch_id IN (SELECT batch_id FROM verdicts WHERE ${ORIGINAL})`),
    laterTests(query, info, null, which),
  ]);
  return {
    file: { path: VALUES_FILE, lines: file.lines, sameAsTested: file.sameAsTested },
    // Without a single saved verdict there is nothing to show. The website has a screen for that.
    settings: saved.length === 0 ? [] : file.settings.map((s) => ({
      ...summary(s, saved.filter((v) => v.setting === s.name).map((v) => ({ verdict: v.verdict, ...freshness(v, info) }))),
      ...(which !== "none" && laterSummary(later.filter((t) => t.setting === s.name))),
    })),
    testedFrom: time?.first?.toISOString() ?? "",
    testedTo: time?.last?.toISOString() ?? "",
  };
}

/** What the main page says about later tests of one line. */
const laterSummary = (later: LaterTest[]) => ({
  laterDiffers: FAILURES.filter((f) => later.some((t) => t.failure === f && t.verdict !== t.original)),
  current: FAILURES.flatMap((failure) => {
    const newest = later.filter((t) => t.failure === failure && t.outdated.length === 0).at(-1);
    return newest ? [{ failure, verdict: newest.verdict }] : [];
  }),
});

/** Full tests from the website and the terminal, each beside the original verdict for the same failure. */
export async function laterTests(query: Query, info: Info, setting: string | null = null, which: Later = "all"): Promise<(LaterTest & { setting: string; rulesVersion: number })[]> {
  const rows = await query<{ batch_id: string; setting: string; failure: Failure; verdict: Verdict; reason: string; rules_version: number; started_at: Date; inputs: string | null } & TestedRow>(
    `SELECT ${TESTED}, v.batch_id, v.setting, v.failure, v.verdict, v.reason, v.rules_version, b.started_at, b.plan->>'inputs' AS inputs
     FROM verdicts v JOIN batches b ON b.id = v.batch_id WHERE v.failure <> 'overall' AND ($1::text IS NULL OR v.setting = $1) ORDER BY b.started_at`, [setting]);
  return rows.flatMap((r) => {
    if (!isLater(r.batch_id) || which === "none" || (which === "saved" && !r.batch_id.startsWith("hand-"))) return [];
    const originals = rows.filter((o) => !isLater(o.batch_id) && o.setting === r.setting && o.failure === r.failure);
    return [{
      id: testNumber(r.batch_id), rulesVersion: r.rules_version, batch: r.batch_id, setting: r.setting, startedAt: r.started_at.toISOString(), failure: r.failure, verdict: r.verdict, reason: r.reason,
      original: originals.length > 0 ? agreed(originals.map((o) => o.verdict)) : null,
      sameCode: originals.some((o) => o.inputs === r.inputs), ...freshness(r, info),
    }];
  });
}

interface SavedPair {
  round: number; momentMs: number; normal: number; changed: number; extra: number; tested: boolean;
  normalRun: string; changedRun: string; normalRecovered?: boolean | null; changedRecovered?: boolean | null;
  second?: number | null; secondRun?: string | null; secondExtra?: number | null; secondNoisy?: boolean; original?: SavedPair;
}
interface VerdictRow extends TestedRow { failure: Failure | "overall"; verdict: Verdict; reason: string; rules_version: number; started_at: Date; limits: Partial<Record<Failure, number>> | null;
  evidence: { pairs?: SavedPair[]; tested?: number; worse?: number; lost?: number; tooNoisy?: number; badRounds?: number; repeats?: number };
}
interface RunRow { id: string; ready_again_seconds: number | null; noisy: string | null; used: string | null; evidence: string | null }

/** Which saved verdicts: those of the original batches, or of one test from the website. */
async function savedTests(query: Query, name: string, batch: string | null): Promise<{ rows: VerdictRow[]; tests: FailureTest[] }> {
  const which = batch === null ? ORIGINAL : "batch_id = $2";
  const values = batch === null ? [name] : [name, batch];
  const [rows, runRows] = await Promise.all([
    query<VerdictRow>(
      `SELECT ${TESTED}, v.batch_id, v.failure, v.verdict, v.reason, v.rules_version, v.evidence, b.started_at, b.plan->'limits' AS limits
       FROM verdicts v JOIN batches b ON b.id = v.batch_id WHERE v.setting = $1 AND ${which.replaceAll("batch_id", "v.batch_id")} ORDER BY b.started_at`, values),
    query<RunRow>(
      `SELECT r.id, r.ready_again_seconds, r.noisy, u.used, u.evidence FROM runs r
       LEFT JOIN setting_usage u ON u.run_id = r.id AND u.setting = $1
       WHERE r.batch_id IN (SELECT batch_id FROM verdicts WHERE setting = $1 AND ${which}) AND (r.removed_setting IS NULL OR r.removed_setting = $1)`, values),
  ]);
  const runs = new Map(runRows.map((r) => [r.id, r]));
  const note = notes.settings[name]; // Other projects have none.

  const side = (run: string, affected: number, recovered: boolean | null | undefined): RunSide => ({
    run, affected, recovered: recovered ?? null,
    readyAgainSeconds: runs.get(run)?.ready_again_seconds ?? null,
    noisy: runs.get(run)?.noisy ?? null,
    slipped: notes.slippedRuns[run]?.text ?? null,
  });

  const complete = (p: SavedPair) => p.normalRun !== null && p.changedRun !== null && p.extra !== null;
  const roundOf = (p: SavedPair): Round => ({
    round: p.round, momentMs: p.momentMs, extra: p.extra, tested: p.tested,
    normal: side(p.normalRun, p.normal, p.normalRecovered),
    changed: side(p.changedRun, p.changed, p.changedRecovered),
    ...(typeof p.second === "number" && { second: { run: p.secondRun!, affected: p.second, extra: p.secondExtra!, noisy: p.secondNoisy === true } }),
    ...(p.original && complete(p.original) && { original: roundOf(p.original) }),
  });

  const tests = FAILURES.flatMap((failure): FailureTest[] => {
    const saved = rows.filter((r) => r.failure === failure);
    const [first] = saved;
    if (!first) return [];
    const limits = saved.map((r) => r.limits?.[failure] ?? notes.limits[r.rules_version]?.[failure]);
    const [limit] = limits;
    if (limit === undefined || limits.some((l) => l !== limit)) throw new Error(`no single limit for ${failure}`);
    return [{
      failure, limit, limitSource: notes.limits[first.rules_version]!.source,
      verdict: agreed(saved.map((r) => r.verdict)),
      ...notes.failures[failure],
      proof: note?.proof ?? "",
      batches: saved.map((r) => {
        const pairs = [...(r.evidence.pairs ?? [])].sort((a, b) => a.round - b.round);
        return {
          batch: r.batch_id, verdict: r.verdict, reason: r.reason,
          tested: r.evidence.tested ?? 0, worse: r.evidence.worse ?? 0, lostRecovery: r.evidence.lost ?? null,
          proofExample: runs.get(pairs[0]?.normalRun ?? "")?.evidence ?? "",
          ...(r.evidence.tooNoisy !== undefined && { tooNoisy: r.evidence.tooNoisy }),
          ...(r.evidence.badRounds !== undefined && { badRounds: r.evidence.badRounds, repeats: r.evidence.repeats ?? 0 }),
          rounds: pairs.filter(complete).map(roundOf),
        };
      }),
    }];
  });
  return { rows, tests };
}

export const oneTestResult = async (query: Query, setting: string, batch: string): Promise<FailureTest | null> =>
  (await savedTests(query, setting, batch)).tests[0] ?? null;

export async function oneSetting(query: Query, name: string, which: Later = "none"): Promise<SettingAnswer | null> {
  const file = readSettingsFile();
  const setting = file.settings.find((s) => s.name === name);
  if (!setting) return null;
  const info = await shopInfo();
  const [{ rows, tests }, later] = await Promise.all([savedTests(query, name, null), laterTests(query, info, name, which)]);
  const note = notes.settings[name]!;
  const overallRows = rows.filter((r) => r.failure === "overall");
  return {
    ...summary(setting, overallRows.map((r) => ({ verdict: r.verdict, ...freshness(r, info) }))),
    removed: file.lines.slice(setting.firstLine - 1, setting.lastLine),
    explanation: note.explanation,
    untested: overallRows.length === 0 ? (note.untested ?? null) : null,
    overall: overallRows.map((o): SavedOverall => ({
      batch: o.batch_id, startedAt: o.started_at.toISOString(), rulesVersion: o.rules_version, verdict: o.verdict, ...freshness(o, info),
      phase: notes.batches[o.batch_id]?.phase ?? "Unknown phase", report: notes.batches[o.batch_id]?.report ?? "",
      failures: FAILURES.flatMap((failure) => rows.filter((r) => r.batch_id === o.batch_id && r.failure === failure)
        .map((r) => ({ failure, verdict: r.verdict, reason: r.reason }))),
    })),
    tests,
    notShown: note.notShown,
    ...(which !== "none" && { ...laterSummary(later), later: later.map(({ setting: _, rulesVersion: _v, ...rest }) => rest) }),
  };
}

/** The page of a project that is not the sample shop. */
export async function oneProject(query: Query, info: Info, which: Later = "all"): Promise<ProjectAnswer> {
  const { project, facts, checked } = info;
  return {
    name: info.name, title: project?.title ?? info.name, // The saved copy says nothing about the state of this computer.
    checkedAt: which === "saved" ? null : checkedAt(info), problem: which === "saved" ? null : problemOf(info.problem, info.name),
    chart: !project ? "" : "oci" in project.chart ? `${project.chart.oci} ${project.chart.version}` : path.relative(ROOT, project.chart.path), copies: facts?.copies ?? null,
    lines: (project?.settings ?? []).map((s) => ({ name: s.name, key: s.value ?? s.line!, fromFinalYaml: s.line !== null, failures: s.failures, gone: facts?.gone.includes(s.name) ?? false })),
    tests: await projectTests(query, info, which),
  };
}
async function projectTests(query: Query, info: Info, which: Later): Promise<ProjectTest[]> {
  const keys = new Map(linesOf(info).map((l) => [l.name, l.key]));
  return (await laterTests(query, info, null, which)).map((t) => ({
    batch: t.batch, test: t.id, startedAt: t.startedAt, setting: t.setting, key: keys.get(t.setting) ?? t.setting, failure: t.failure, verdict: t.verdict, reason: t.reason, rulesVersion: t.rulesVersion, outdated: t.outdated, earlierRules: t.earlierRules,
  }));
}
export async function oneProjectResult(query: Query, info: Info, batch: string, which: Later = "all"): Promise<ProjectResult | null> {
  const test = (await projectTests(query, info, which)).find((t) => t.batch === batch);
  const result = test && (await oneTestResult(query, test.setting, batch));
  return result ? { ...test, result } : null;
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
    FROM batches b LEFT JOIN runs r ON r.batch_id = b.id
    WHERE b.id NOT LIKE 'web-%' AND b.id NOT LIKE 'hand-%' GROUP BY b.id ORDER BY b.started_at DESC, b.id`);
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

/** The runner's own words, unless they carry the raw output of another program. */
export function plainReason(reason: string | null): string | null {
  if (reason === null) return null;
  const raw = /[\n\/{}]|kubectl|docker|helm|configjury-|ECONN|exit \d/;
  return reason.length > 300 || raw.test(reason) ? "A program that the runner needs reported an error. The details are in the raw files." : reason;
}

export async function oneRun(query: Query, id: string): Promise<RunAnswer | null> {
  // The columns are named one by one. "details" also holds internal names, so it is not sent.
  const [[r], usage] = await Promise.all([
    query<any>(`SELECT id, batch_id, position, round, failure, removed_setting, status, reason, noisy, started_at, finished_at,
      planned_moment_ms, actual_moment_ms, requests, failed, slow, p50_ms, p95_ms, max_ms, ready_again_seconds, recovered, marker_survived,
      details->>'again' IS NULL AND EXISTS (SELECT 1 FROM runs a WHERE a.batch_id = runs.batch_id AND a.failure = runs.failure AND a.round = runs.round AND a.details->>'again' = 'true') AS replaced
      FROM runs WHERE id = $1`, [id]),
    query<{ setting: string; used: string; evidence: string }>("SELECT setting, used, evidence FROM setting_usage WHERE run_id = $1 ORDER BY setting", [id]),
  ]);
  if (!r) return null;
  return {
    id: r.id, batch: r.batch_id, position: r.position, round: r.round, failure: r.failure, removedSetting: r.removed_setting,
    status: r.status, reason: plainReason(r.reason), noisy: r.noisy, slipped: notes.slippedRuns[r.id]?.text ?? null, replaced: r.replaced,
    startedAt: r.started_at.toISOString(), finishedAt: r.finished_at?.toISOString() ?? null,
    plannedMomentMs: r.planned_moment_ms, actualMomentMs: r.actual_moment_ms,
    requests: r.requests, failed: r.failed, slow: r.slow, p50Ms: r.p50_ms, p95Ms: r.p95_ms, maxMs: r.max_ms,
    readyAgainSeconds: r.ready_again_seconds, recovered: r.recovered, markerSurvived: r.marker_survived, usage,
  };
}
