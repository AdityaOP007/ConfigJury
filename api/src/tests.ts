// Puts the queue and the saved runs together for the website. Verdicts come from the
// "verdicts" table, as everywhere. The differences shown during a test are plain subtractions.
import { nextAttempt } from "../../runner/src/plan.ts";
import { choices, estimateFor, secondsFor } from "./choices.ts";
import type { Query } from "./database.ts";
import { readSettingsFile } from "./files.ts";
import { findTest, listTests, MAX_OPEN, workerIsOn, type Row } from "./queue.ts";
import { laterTests, oneTestResult, plainReason } from "./results.ts";
import type { LiveRound, LiveSide, Problem, ProblemCode, TestAnswer, TestsAnswer, TestSummary, Verdict } from "./types.ts";

const PROBLEMS: Record<ProblemCode, [text: string, command?: string]> = {
  docker_off: ["Docker does not answer. Start it, and the test begins by itself.", "sudo systemctl start docker"],
  cluster_missing: ["The test cluster does not exist yet. Create it, then install the sample shop.", "pnpm run setup && pnpm run deploy"],
  cluster_off: ["The test cluster is switched off. Start it, and the test goes on by itself.", "docker start configjury-control-plane"],
  cluster_not_ready: ["The test cluster is on, but not ready yet. This usually takes less than a minute."],
  app_missing: ["The sample shop is not installed in the cluster. Install it, and the test begins by itself.", "pnpm run deploy"],
  inotify_low: ["Linux allows too few watched files for several clusters. The test could fail halfway. Raise the limit, and the test begins by itself.", "sudo sysctl fs.inotify.max_user_instances=512 fs.inotify.max_user_watches=524288"],
  disk_full: ["Less than 5 GB of disk space is free. Free some space, and the test begins by itself."],
  other_runner: ["Another test runner is working, for example one that was started in a terminal. Only one may work at a time, so this test waits for it."],
  paused: ["The website was stopped during this test. The finished runs are saved, and the test goes on from there."],
  cleaning_waits: ["Something of this test may still be in the cluster, and the cluster does not answer. It is cleaned up as soon as the cluster is back.", "docker start configjury-control-plane"],
  code_changed: ["The code of the test changed while it was interrupted. Old and new runs would not be comparable, so it was not continued. Please start it again."],
  cannot_stay_awake: ["The laptop could not be kept awake, so nothing was started."],
  runner_error: ["The runner stopped with an error three times. Its log is in the folder api/logs."],
  not_allowed: ["This combination of line and failure is not on the list of allowed tests."],
};
const problemOf = (code: string | null): Problem | null => {
  if (code === null) return null;
  const [text, command = null] = PROBLEMS[code as ProblemCode] ?? ["Something unexpected stopped this test."];
  return { text, command };
};

const summaryOf = (t: Row, keys: Map<string, string>, verdict: Verdict | null): TestSummary => ({
  id: t.id, kind: t.kind, setting: t.setting, key: keys.get(t.setting) ?? t.setting, failure: t.failure, state: t.state, development: t.development,
  cancelling: t.state === "running" && t.cancel_requested_at !== null, problem: problemOf(t.problem),
  createdAt: t.created_at.toISOString(), startedAt: t.started_at?.toISOString() ?? null, finishedAt: t.finished_at?.toISOString() ?? null,
  estimatedSeconds: estimateFor(t.kind, t.setting, t.failure),
  verdict: t.state === "finished" && t.kind === "full" ? verdict : null,
});
const keysOf = () => new Map(readSettingsFile().settings.map((s) => [s.name, s.key]));

export async function allTests(results: Query, queue: Query): Promise<TestsAnswer> {
  const [rows, workerOn, later] = await Promise.all([listTests(queue), workerIsOn(queue), laterTests(results)]);
  const keys = keysOf();
  return { choices: choices(), workerOn, maxOpen: MAX_OPEN, tests: rows.map((t) => summaryOf(t, keys, later.find((l) => l.batch === t.batch)?.verdict ?? null)) };
}

interface PlanRow { runs: { position: number; round: number; momentMs: number; setting: string | null; failure: string }[] | null; seed: string; rules_version: number }
interface RunRow { id: string; position: number; status: "valid" | "invalid" | "failed"; interrupted: boolean; affected: number | null; noisy: string | null; reason: string | null }

export async function oneTest(results: Query, queue: Query, id: number): Promise<TestAnswer | null> {
  const t = await findTest(queue, id);
  if (!t) return null;
  const [open, workerOn, [plan], runs, later, result] = await Promise.all([
    listTests(queue), workerIsOn(queue),
    results<PlanRow>("SELECT plan->'runs' AS runs, plan->>'seed' AS seed, (plan->>'rulesVersion')::int AS rules_version FROM batches WHERE id = $1", [t.batch]),
    results<RunRow>("SELECT id, position, status, interrupted, failed + slow AS affected, noisy, reason FROM runs WHERE batch_id = $1 ORDER BY position, started_at", [t.batch]),
    laterTests(results, t.setting),
    t.state === "finished" && t.kind === "full" ? oneTestResult(results, t.setting, t.batch!) : null,
  ]);
  const mine = later.find((l) => l.batch === t.batch);
  const summary = summaryOf(t, keysOf(), mine?.verdict ?? null);
  const places = plan?.runs ?? [];
  const isDone = (position: number) => nextAttempt(runs.filter((r) => r.position === position)) === null;
  const left = places.filter((p) => !isDone(p.position));
  const running = t.state === "running";
  const now = new Date();

  // The rounds in the order in which they happen.
  const rounds: LiveRound[] = [...new Set(places.map((p) => p.round))].flatMap((round) => {
    const side = (setting: string | null): LiveSide | null => {
      const place = places.find((p) => p.round === round && p.setting === setting);
      const run = runs.find((r) => r.position === place?.position && r.status === "valid");
      return run && run.affected !== null ? { run: run.id, affected: run.affected, noisy: run.noisy !== null } : null;
    };
    const [normal, changed] = [side(null), side(t.setting)];
    if (!normal && !changed) return [];
    return [{ round, momentMs: places.find((p) => p.round === round)!.momentMs, normal, changed, extra: normal && changed ? changed.affected - normal.affected : null }];
  });

  const at = running && t.progress && !isDone(t.progress.position) ? places.find((p) => p.position === t.progress!.position) : undefined;
  let secondsLeft: number | null = null;
  if (running && !t.cancel_requested_at && !t.problem) {
    const spent = (now.getTime() - (at ? Date.parse(t.progress!.stepStartedAt) : t.started_at!.getTime())) / 1000;
    // Each step has its usual share of a run, so the time left does not jump when a step begins.
    const whole = at ? secondsFor([at]) : 0;
    const before = at ? { install: 0, load: 12, failure: 45, cleanup: whole - 8 }[t.progress!.step] : 0;
    secondsLeft = places.length === 0 ? Math.max(0, summary.estimatedSeconds - spent)
      : secondsFor(left) - (at ? Math.min(whole, before + spent) : 0);
  }
  return {
    ...summary, now: now.toISOString(), workerOn, onBattery: running && t.warning === "on_battery",
    ahead: t.state === "waiting" ? open.filter((o) => (o.state === "waiting" || o.state === "running") && o.id < t.id).length : 0,
    batch: t.batch, seed: plan?.seed ?? null, rulesVersion: plan?.rules_version ?? null,
    runsPlanned: places.length || (t.kind === "quick" ? 2 : 20), runsDone: places.length - left.length, secondsLeft,
    current: at ? {
      runNumber: at.position, roundNumber: [...new Set(places.map((p) => p.round))].indexOf(at.round) + 1, withLine: at.setting === null,
      again: t.progress!.attempt > 1, step: t.progress!.step, stepStartedAt: t.progress!.stepStartedAt,
    } : null,
    rounds,
    unusable: runs.filter((r) => r.status !== "valid").map((r) => ({
      run: r.id, reason: r.interrupted ? "It was interrupted, so it does not count." : plainReason(r.reason) ?? "It was not usable.",
    })),
    result, original: mine?.original ?? null, sameCode: mine?.sameCode ?? null,
  };
}
