// The worker: a process of its own that takes the oldest test from the queue and starts the
// runner for it. All it knows is in the database, so a new worker can carry on at any moment.
import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type pg from "pg";
import { isPlaceDone, placesOf, type PlannedRun } from "../../runner/src/plan.ts";
import { isAllowed } from "./choices.ts";
import { projectInfo } from "./projects.ts";
import { closeReaders, connectOnce, isOff, NotSetUp, PORT, QUEUER, resultsOf } from "./database.ts";
import { ROOT } from "./files.ts";
import { thisComputer, type Machine } from "./machine.ts";
import { COLUMNS, WORKER_LOCK, type Row } from "./queue.ts";
import type { ProblemCode, TestState } from "./types.ts";

interface Child {
  process: ChildProcess;
  test: number;
  batch: string;
  log: string;
  /** Where this start's part of the log begins. */
  logStart: number;
  startedAt: number;
  stopped: boolean;
  exit: number | "killed" | null;
}

export interface WorkerOptions { port?: number; machine?: Machine; logs?: string; pollMs?: number; signal: AbortSignal }

const MAX_CRASHES = 3;

export async function work({ port = PORT, machine = thisComputer, logs = path.join(ROOT, "api/logs"), pollMs = 500, signal }: WorkerOptions): Promise<void> {
  let child: Child | null = null; // Outlives a lost database connection.
  let queue: pg.Client;
  const pause = (ms = pollMs) => sleep(ms, undefined, { signal }).catch(() => {});
  const say = (text: string) => console.log(`[worker] ${text}`);
  mkdirSync(logs, { recursive: true });

  const change = async (id: number, values: Partial<Record<"state" | "problem" | "warning" | "batch" | "progress" | "crashes", unknown>>) => {
    const names = Object.keys(values);
    await queue.query(`UPDATE queue.tests SET ${names.map((n, i) => `${n} = $${i + 2}`).join(", ")} WHERE id = $1`, [id, ...Object.values(values)]);
  };
  const setProblem = async (test: Row, problem: ProblemCode | null) => {
    if (test.problem !== problem) await change(test.id, { problem });
  };
  const end = async (test: Row, state: TestState, problem: ProblemCode | null = null) => {
    await queue.query("UPDATE queue.tests SET state = $2, problem = $3, finished_at = now(), progress = NULL WHERE id = $1 AND state = 'running'", [test.id, state, problem]);
    say(`Test ${test.id}: ${state}${problem ? ` (${problem})` : ""}`);
  };

  function startRunner(test: Row, args: string[], batch: string): Child {
    const log = path.join(logs, `test-${test.id}.log`);
    const file = openSync(log, "a", 0o600);
    try {
      const [command, ...first] = machine.runner;
      // No shell. The runner writes into a file, so it can still speak when this worker is gone.
      // It holds our pipe as its standard input: when the pipe closes, it cleans up and stops.
      // "detached" keeps Ctrl+C away from it, so that only the worker decides.
      const started = spawn(command!, [...first, ...args], { cwd: ROOT, stdio: ["pipe", file, file], detached: true });
      const made: Child = { process: started, test: test.id, batch, log, logStart: statSync(log).size, startedAt: Date.now(), stopped: false, exit: null };
      started.stdin!.on("error", () => {});
      started.on("error", () => (made.exit ??= "killed"));
      started.on("exit", (code) => (made.exit ??= code ?? "killed"));
      return made;
    } finally {
      closeSync(file);
    }
  }
  const stopChild = (c: Child) => {
    if (c.stopped || c.exit !== null) return;
    c.stopped = true;
    c.process.kill("SIGTERM"); // The runner then deletes its namespace, which also ends any database lock in it.
  };

  /** What stops this test: something on this computer, or its project. */
  const problemOf = async (test: Row): Promise<ProblemCode | null> => (await machine.problem()) ?? (machine.needsCheck ? ((await projectInfo(test.project))?.problem ?? null) : null);

  /** Is nothing left behind? Uses the runner's own cleanup if something is. */
  async function clean(test: Row, always = false): Promise<boolean> {
    const isClean = async () => (await machine.leftovers()).length === 0 && (await machine.lockedBy()) === null;
    try {
      if (!always && (await isClean())) return true;
      const cleaner = startRunner(test, ["cleanup"], test.batch ?? "");
      while (cleaner.exit === null) await sleep(100);
      return await isClean();
    } catch {
      return false; // The cluster does not answer.
    }
  }

  /** Are all results of this test really in the database? */
  async function isStored(test: Row): Promise<boolean> {
    const query = resultsOf(test.project, port);
    const [plan] = await query<{ plan: { runs: PlannedRun[]; rulesVersion: number; practice: boolean } | null }>("SELECT plan FROM batches WHERE id = $1", [test.batch]);
    if (!plan?.plan) return false;
    const runs = await query<{ position: number; status: "valid" | "invalid" | "failed"; interrupted: boolean; noisy: string | null; again: boolean }>("SELECT position, status, interrupted, noisy, coalesce((details->>'again')::boolean, false) AS again FROM runs WHERE batch_id = $1", [test.batch]);
    if (!placesOf(plan.plan, runs).every((p) => isPlaceDone(runs, p))) return false;
    if (test.kind === "quick") return true;
    return (await query("SELECT 1 FROM verdicts WHERE batch_id = $1 AND setting = $2", [test.batch, test.setting])).length === 2;
  }

  /** The runner has ended. What does that mean for the test? */
  async function settle(test: Row, ended: Child): Promise<void> {
    const stored = ended.exit === 0 && (await isStored(test));
    if (stored) {
      if (await clean(test)) await end(test, "finished"); // Also if a cancel came too late.
      else return setProblem(test, "cleaning_waits");
      child = null;
      return;
    }
    if (test.cancel_requested_at) {
      child = null;
      return finishCancel(test, ended.exit !== 130);
    }
    if (signal.aborted) return; // Handled when the worker ends.
    const text = readFileSync(ended.log, "utf8").slice(ended.logStart);
    if (/changed since this batch started|The rules changed after this batch started/.test(text)) {
      if (!(await clean(test))) return setProblem(test, "cleaning_waits");
      child = null;
      return end(test, "interrupted", "code_changed");
    }
    child = null;
    if (/Another runner is active/.test(text) || ended.stopped) return setProblem(test, "other_runner");
    if (/Could not keep the laptop awake/.test(text)) {
      if (!(await clean(test))) return setProblem(test, "cleaning_waits");
      return end(test, "failed", "cannot_stay_awake");
    }
    // Something on this computer may be off now. That is not the test's fault, so it waits and resumes.
    const problem = await problemOf(test);
    if (problem) return setProblem(test, problem);
    say(`Test ${test.id}: the runner ended early (${ended.exit}). See ${path.relative(ROOT, ended.log)}`);
    await change(test.id, { crashes: test.crashes + 1 });
    if (test.crashes + 1 < MAX_CRASHES) return; // The next look starts it again.
    if (await clean(test, true)) return end(test, "failed", "runner_error");
    await change(test.id, { crashes: test.crashes, problem: "cleaning_waits" });
  }

  async function finishCancel(test: Row, always: boolean): Promise<void> {
    if (await clean(test, always)) await end(test, "cancelled");
    else await setProblem(test, "cleaning_waits");
  }

  /** The running test: start its runner, watch it, or end it. */
  async function lookAfter(test: Row): Promise<void> {
    if (child && child.test === test.id) {
      if (child.exit !== null) return settle(test, child);
      if (test.cancel_requested_at) stopChild(child);
      const file = path.join(machine.results, child.batch, "progress.json");
      const progress = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
      if (progress && Date.parse(progress.stepStartedAt) >= child.startedAt && JSON.stringify(progress) !== JSON.stringify(test.progress)) await change(test.id, { progress });
      return;
    }
    // No runner of ours. An older worker's runner may still be cleaning up, or someone started one by hand.
    if ((await machine.runners()).length > 0) return setProblem(test, "other_runner");
    if (test.cancel_requested_at) return finishCancel(test, true);
    if (!(await isAllowed(test.project, test.setting, test.failure))) return end(test, "failed", "not_allowed");
    const problem = await problemOf(test);
    if (problem) return setProblem(test, problem);
    const resume = test.batch !== null && existsSync(path.join(machine.results, test.batch, "plan.json"));
    const batch = resume ? test.batch! : `web-${test.id}-${new Date().toISOString().slice(0, 19).replaceAll(/[-:]/g, "")}`;
    // The name is saved first. A worker that dies here leaves nothing that the next one cannot find.
    await change(test.id, { batch, problem: null, progress: null, warning: (await machine.onBattery()) ? "on_battery" : null });
    child = startRunner(test, resume ? ["judge", "--resume", batch, "--watched"]
      : ["judge", "--project", test.project, "--setting", test.setting, "--failure", test.failure, "--rounds", test.kind === "quick" ? "1" : "10", "--batch", batch, "--watched"], batch);
    say(`Test ${test.id}: ${resume ? "continuing" : "starting"} ${batch}`);
  }

  async function look(): Promise<void> {
    const [running] = (await queue.query<Row>(`SELECT ${COLUMNS} FROM queue.tests WHERE state = 'running'`)).rows;
    if (running) return lookAfter(running);
    const [next] = (await queue.query<Row>(`SELECT ${COLUMNS} FROM queue.tests WHERE state = 'waiting' ORDER BY id LIMIT 1`)).rows;
    if (!next) return;
    const problem = (await machine.runners()).length > 0 ? "other_runner" : await problemOf(next);
    if (problem) {
      await setProblem(next, problem);
      return pause(2000);
    }
    // If it was cancelled a moment ago, this changes nothing.
    await queue.query("UPDATE queue.tests SET state = 'running', problem = NULL, started_at = coalesce(started_at, now()) WHERE id = $1 AND state = 'waiting'", [next.id]);
  }

  let told = "";
  const tellOnce = (text: string) => { if (text !== told) say(told = text); };
  while (!signal.aborted) {
    try {
      queue = await connectOnce(QUEUER, port);
      try {
        const { rows } = await queue.query("SELECT pg_try_advisory_lock($1, $2) AS mine", [...WORKER_LOCK]);
        if (!rows[0].mine) {
          tellOnce("Another worker is active. Waiting for it to end.");
          await pause(1000);
          continue;
        }
        tellOnce("Ready");
        while (!signal.aborted) {
          await look();
          await pause();
        }
        // The website is being stopped. The test goes back to the front of the queue, to be continued later.
        if (child) {
          const mine: Child = child;
          stopChild(mine);
          while (mine.exit === null) await sleep(100);
          const [test] = (await queue.query<Row>(`SELECT ${COLUMNS} FROM queue.tests WHERE id = $1 AND state = 'running'`, [mine.test])).rows;
          if (test) await settle(test, mine);
          child = null;
        }
        await queue.query("UPDATE queue.tests SET state = 'waiting', problem = 'paused', progress = NULL WHERE state = 'running' AND cancel_requested_at IS NULL");
      } finally {
        await queue.end().catch(() => {});
      }
    } catch (error) {
      if (isOff(error)) tellOnce("The results database is off. Waiting for it.");
      else if (error instanceof NotSetUp) tellOnce("The database user for the queue does not exist yet.");
      else say(`Error: ${(error as Error).message}`);
      await pause(1000);
    }
  }
  // Only if the database went away in the end: never leave a runner behind.
  const last = child as Child | null;
  if (last && last.exit === null) {
    stopChild(last);
    while (last.exit === null) await sleep(100);
  }
  await closeReaders();
}

if (import.meta.main) {
  const stop = new AbortController();
  for (const name of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(name, () => stop.abort());
  // The website holds the other end. If it dies, the worker ends too, and puts its test back.
  if (process.argv.includes("--with-website")) process.stdin.on("error", () => {}).on("close", () => stop.abort()).resume();
  await work({ signal: stop.signal });
  process.exit();
}
