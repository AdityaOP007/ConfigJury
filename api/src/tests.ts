// Puts the queue and the saved runs together for the website. Verdicts come from the
// "verdicts" table, as everywhere. The differences shown during a test are plain subtractions.
import { CLUSTER } from "../../scripts/lib.mjs";
import { isPlaceDone, mustRepeat, placesOf, type PlannedRun } from "../../runner/src/plan.ts";
import { choices, estimateFor, FULL_RUNS, linesOf, secondsFor } from "./choices.ts";
import type { Query } from "./database.ts";
import { projectInfo, type Info } from "./projects.ts";
import { findTest, listTests, MAX_OPEN, workerIsOn, type Row } from "./queue.ts";
import { laterTests, oneTestResult, plainReason } from "./results.ts";
import type { LaterTest, LiveRound, LiveSide, Problem, ProblemCode, TestAnswer, TestsAnswer, TestSummary, Verdict } from "./types.ts";

const PROBLEMS: Record<ProblemCode, [text: string, command?: string]> = {
  docker_off: ["Docker does not answer. Start it, and the test begins by itself.", "sudo systemctl start docker"],
  cluster_missing: ["The test cluster does not exist yet. Create it, and the test begins by itself.", "pnpm run setup"],
  cluster_off: ["The test cluster is switched off. Start it, and the test goes on by itself.", `docker start ${CLUSTER}-control-plane`],
  cluster_not_ready: ["The test cluster is on, but not ready yet. This usually takes less than a minute."],
  inotify_low: ["Linux allows too few watched files for several clusters. The test could fail halfway. Raise the limit, and the test begins by itself.", "sudo sysctl fs.inotify.max_user_instances=512 fs.inotify.max_user_watches=524288"],
  disk_full: ["Less than 5 GB of disk space is free. Free some space, and the test begins by itself."],
  other_runner: ["Another test runner is working, for example one that was started in a terminal. Only one may work at a time, so this test waits for it."],
  paused: ["The website was stopped during this test. The finished runs are saved, and the test goes on from there."],
  cleaning_waits: ["Something of this test may still be in the cluster, and the cluster does not answer. It is cleaned up as soon as the cluster is back.", `docker start ${CLUSTER}-control-plane`],
  code_changed: ["The code of the test changed while it was interrupted. Old and new runs would not be comparable, so it was not continued. Please start it again."],
  cannot_stay_awake: ["The laptop could not be kept awake, so nothing was started."],
  runner_error: ["The runner stopped with an error three times. Its log is in the folder api/logs."],
  not_checked: ["This project was not checked yet, or its files changed since the check. Check it, and the test begins by itself.", "pnpm run app check PROJECT"],
  values_missing: ["Some test values of this project are missing. Write them into the file .env in its folder, and the test begins by itself.", "pnpm run app check PROJECT"],
  project_broken: ["The file configjury.yaml of this project has a problem. This command says which one.", "pnpm run app check PROJECT"],
  not_allowed: ["This combination of line and failure is not on the list of allowed tests."],
};
export const problemOf = (code: string | null, project: string): Problem | null => {
  if (code === null) return null;
  const [text, command = null] = PROBLEMS[code as ProblemCode] ?? ["Something unexpected stopped this test."];
  return { text, command: command?.replace("PROJECT", project) ?? null };
};

/** A project whose folder is gone keeps its history. */
const infoOf = async (name: string): Promise<Info> => (await projectInfo(name)) ?? { name, project: null, facts: null, checked: null, files: {}, problem: "project_broken" };
const summaryOf = (t: Row, info: Info, mine: LaterTest | null): TestSummary => ({
  id: t.id, project: t.project, projectTitle: info.project?.title ?? t.project, kind: t.kind, setting: t.setting, key: linesOf(info).find((l) => l.name === t.setting)?.key ?? t.setting, failure: t.failure, state: t.state, development: t.development,
  cancelling: t.state === "running" && t.cancel_requested_at !== null, problem: problemOf(t.problem, t.project),
  createdAt: t.created_at.toISOString(), startedAt: t.started_at?.toISOString() ?? null, finishedAt: t.finished_at?.toISOString() ?? null,
  estimatedSeconds: estimateFor(info, t.kind, t.setting, t.failure),
  verdict: t.state === "finished" && t.kind === "full" ? (mine?.verdict ?? null) : null, outdated: mine?.outdated ?? [], earlierRules: mine?.earlierRules ?? null,
});
const mineOf = (t: Row, later: LaterTest[]) => later.find((l) => l.batch === t.batch) ?? null;

export async function allTests(results: Query, queue: Query, project: string): Promise<TestsAnswer | null> {
  const info = await projectInfo(project);
  if (!info) return null;
  const [rows, workerOn, later] = await Promise.all([listTests(queue), workerIsOn(queue), laterTests(results, info)]);
  const shown = rows.filter((t) => t.project === project || t.state === "waiting" || t.state === "running");
  return {
    project: { name: project, title: info.project?.title ?? project, checkedAt: info.checked?.passedAt ?? null }, problem: problemOf(info.problem, project),
    choices: choices(info), workerOn, maxOpen: MAX_OPEN,
    tests: await Promise.all(shown.map(async (t) => summaryOf(t, await infoOf(t.project), t.project === project ? mineOf(t, later) : null))),
  };
}

interface PlanRow { runs: PlannedRun[] | null; practice: boolean; seed: string; rules_version: number }
interface RunRow { id: string; position: number; status: "valid" | "invalid" | "failed"; interrupted: boolean; affected: number | null; noisy: string | null; reason: string | null; again: boolean }

export async function oneTest(resultsFor: (project: string) => Query, queue: Query, id: number): Promise<TestAnswer | null> {
  const t = await findTest(queue, id);
  if (!t) return null;
  const [results, info] = [resultsFor(t.project), await infoOf(t.project)];
  const [open, workerOn, [plan], runs, later, result] = await Promise.all([
    listTests(queue), workerIsOn(queue),
    results<PlanRow>("SELECT plan->'runs' AS runs, coalesce((plan->>'practice')::boolean, false) AS practice, plan->>'seed' AS seed, (plan->>'rulesVersion')::int AS rules_version FROM batches WHERE id = $1", [t.batch]),
    results<RunRow>("SELECT id, position, status, interrupted, failed + slow AS affected, noisy, reason, coalesce((details->>'again')::boolean, false) AS again FROM runs WHERE batch_id = $1 ORDER BY position, started_at", [t.batch]),
    laterTests(results, info, t.setting),
    t.state === "finished" && t.kind === "full" ? oneTestResult(results, t.setting, t.batch!) : null,
  ]);
  const mine = later.find((l) => l.batch === t.batch);
  const summary = summaryOf(t, info, mine ?? null);
  const places = plan?.runs ?? [];
  const kind = { rulesVersion: plan?.rules_version ?? 0, practice: plan?.practice ?? false, runs: places };
  // A noisy round is done again, so the list can grow during the test.
  const all = placesOf(kind, runs);
  const left = all.filter((p) => !isPlaceDone(runs, p));
  const running = t.state === "running";
  const now = new Date();

  // The rounds in the order in which they happen.
  const rounds: LiveRound[] = [...new Set(places.map((p) => p.round))].flatMap((round) => {
    const again = mustRepeat(kind, places.filter((p) => p.round === round), runs);
    const side = (setting: string | null, second = false): LiveSide | null => {
      const place = places.find((p) => p.round === round && p.setting === setting && Boolean(p.second) === second);
      const run = runs.find((r) => r.position === place?.position && r.again === again && r.status === "valid");
      return run && run.affected !== null ? { run: run.id, affected: run.affected, noisy: run.noisy !== null } : null;
    };
    const [normal, second, changed] = [side(null), side(null, true), side(t.setting)];
    if (!normal && !second && !changed) return [];
    return [{ round, momentMs: places.find((p) => p.round === round)!.momentMs, normal, changed, second, again, extra: !normal || !changed ? null : kind.rulesVersion < 4 || kind.practice ? changed.affected - normal.affected : second ? changed.affected - Math.max(normal.affected, second.affected) : null }];
  });

  const atPlace = running && t.progress ? left.find((p) => p.run.position === t.progress!.position && p.again === Boolean(t.progress!.again)) : undefined;
  const at = atPlace?.run;
  let secondsLeft: number | null = null;
  if (running && !t.cancel_requested_at && !t.problem) {
    const spent = (now.getTime() - (at ? Date.parse(t.progress!.stepStartedAt) : t.started_at!.getTime())) / 1000;
    // Each step has its usual share of a run, so the time left does not jump when a step begins.
    const whole = at ? secondsFor(info, [at]) : 0;
    const before = at ? { install: 0, load: 12, failure: 45, cleanup: whole - 8 }[t.progress!.step] : 0;
    secondsLeft = places.length === 0 ? Math.max(0, summary.estimatedSeconds - spent)
      : secondsFor(info, left.map((p) => p.run)) - (at ? Math.min(whole, before + spent) : 0);
  }
  return {
    ...summary, now: now.toISOString(), workerOn, onBattery: running && t.warning === "on_battery",
    ahead: t.state === "waiting" ? open.filter((o) => (o.state === "waiting" || o.state === "running") && o.id < t.id).length : 0,
    batch: t.batch, seed: plan?.seed ?? null, rulesVersion: plan?.rules_version ?? null,
    runsPlanned: all.length || (t.kind === "quick" ? 2 : FULL_RUNS), runsDone: all.length - left.length, secondsLeft,
    current: at ? {
      runNumber: all.indexOf(atPlace!) + 1, roundNumber: [...new Set(places.map((p) => p.round))].indexOf(at.round) + 1, withLine: at.setting === null, second: at.second === true,
      again: t.progress!.attempt > 1, repeatedRound: atPlace!.again, step: t.progress!.step, stepStartedAt: t.progress!.stepStartedAt,
    } : null,
    rounds,
    unusable: runs.filter((r) => r.status !== "valid").map((r) => ({
      run: r.id, reason: r.interrupted ? "It was interrupted, so it does not count." : plainReason(r.reason) ?? "It was not usable.",
    })),
    result, original: mine?.original ?? null, sameCode: mine?.sameCode ?? null,
  };
}
