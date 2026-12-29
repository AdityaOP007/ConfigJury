// Behaves like the real runner towards the worker: the same options, files, lock, exit codes and
// database rows, stored by the runner's own code. But it measures nothing. All its numbers are made up,
// and it can only write into the throwaway database of the tests.
import { createHash } from "node:crypto";
import { mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import pg from "pg";
import { prepareTables, schemaOf, storePlan, storeRuns, storeVerdicts } from "../../../runner/src/database.ts";
import { FULL_ROUNDS, attemptsAt, nextAttempt, nextPlace, planRuns, type Plan } from "../../../runner/src/plan.ts";
import { judgePlan } from "../../../runner/src/rounds.ts";
import { loadProject, projectFiles } from "../../../runner/src/project.ts";
import type { RunRecord } from "../../../runner/src/run.ts";
import { LATEST_RULES } from "../../../runner/src/verdict.ts";
import { read } from "./world.ts";

const folder = process.argv[2]!;
const port = Number(process.env.RESULTS_DB_PORT);
if (port === 55432) throw new Error("this is not a test database");
const { values, positionals: [command] } = parseArgs({ args: process.argv.slice(3), allowPositionals: true, options: {
  project: { type: "string" }, setting: { type: "string" }, failure: { type: "string" }, rounds: { type: "string" }, batch: { type: "string" }, resume: { type: "string" }, watched: { type: "boolean" } } });
const results = path.join(folder, "results"), lock = path.join(results, ".lock"), spaces = path.join(folder, "namespaces");
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const holder = Number(read(folder, "results/.lock"));
if (holder && alive(holder)) { console.error(`\nERROR: Another runner is active (process ${holder}). Only one run may happen at a time.`); process.exit(1); }
rmSync(lock, { force: true });
writeFileSync(openSync(lock, "wx"), String(process.pid));
for (const name of readdirSync(spaces)) rmSync(path.join(spaces, name));
if (command === "cleanup") { rmSync(lock); process.exit(0); }

let stopped = false;
const stop = () => { stopped = true; };
process.on("SIGTERM", stop);
process.stdin.on("error", () => {}).on("close", stop).resume();
const speed = () => Number(read(folder, "speed") ?? 20);
const wait = async (ms: number) => { for (const until = Date.now() + ms; Date.now() < until && !stopped; ) await sleep(Math.min(20, Math.max(1, until - Date.now()))); };
const project = values.project ?? /"project":"([a-z0-9-]+)"/.exec(read(folder, `results/${values.resume}/plan.json`) ?? "")?.[1] ?? "sample-shop";
const pool = new pg.Pool({ options: `-c search_path=${schemaOf(project)}`, host: "127.0.0.1", port, user: "configjury", database: "configjury", password: /=(.+)/.exec(readFileSync(process.env.OWNER_FILE!, "utf8"))![1], connectionTimeoutMillis: 1000 });
pool.on("error", () => {});
// The real runner starts the database again if it is off. Here a missing row stands for that failure.
const store = (work: () => Promise<void>) => work().catch(() => console.log("WARNING: not stored in the results database"));
const leave = (code: number) => { rmSync(lock, { force: true }); process.exit(code); };

const batch = values.resume ?? values.batch!;
const home = path.join(results, batch), planFile = path.join(home, "plan.json"), runsFile = path.join(home, "runs.json");
const save = (file: string, content: unknown) => { writeFileSync(`${file}.tmp`, JSON.stringify(content)); renameSync(`${file}.tmp`, file); };
await wait(speed());
if (stopped) leave(130);
let plan: Plan, records: RunRecord[] = [];
if (values.resume) {
  plan = JSON.parse(readFileSync(planFile, "utf8"));
  records = JSON.parse(read(home, "runs.json") ?? "[]");
  if (read(folder, "fail") === "changed") { console.error("\nERROR: The runner, rules, load test, chart, config or an image changed since this batch started, so it cannot be resumed."); leave(1); }
} else {
  const tests = { [values.failure!]: [values.setting!] };
  const quick = values.rounds === "1";
  const runs = planRuns(batch, tests, FULL_ROUNDS, { second: !quick, rules: LATEST_RULES });
  plan = { batch, practice: quick, seed: batch, project, limits: { gentle: 10, crash: 10, freeze: 40, stall: 40 }, rulesVersion: LATEST_RULES, rulesChecksum: createHash("sha256").update(readFileSync(path.join(import.meta.dirname, `../../../runner/VERDICT-RULES-V${LATEST_RULES}.md`))).digest("hex"), inputs: "pretend", imageTag: "pretend", settings: [values.setting!], tests, stopIfNeeded: null, rounds: Number(values.rounds), runs: quick ? runs.slice(0, 2) : runs };
  mkdirSync(home);
  save(planFile, plan);
  // Real checksums, so that a pretend verdict is up to date until a file changes.
  save(path.join(home, "inputs.json"), { files: await projectFiles(await loadProject(project)) });
}
if (read(folder, "fail") === "always") { console.error("\nERROR: /home/secret/path kubectl failed"); leave(1); }
await store(async () => { if (project !== "sample-shop") await prepareTables(pool, project); await storePlan(pool, plan); });

for (let todo = nextPlace(plan, records); todo && !stopped; todo = nextPlace(plan, records)) {
  const { run: place, again } = todo;
  const next = nextAttempt(attemptsAt(records, place.position, again))!;
  const name = `${String(place.position).padStart(2, "0")}-${place.failure}-${place.setting ?? "normal"}${place.second ? "-2" : ""}${again ? "-again" : ""}${next.attempt > 1 ? `-try${next.attempt}` : ""}`;
  const space = path.join(spaces, `${batch}-${place.position}`), startedAt = new Date().toISOString();
  const step = (s: string) => save(path.join(home, "progress.json"), { position: place.position, attempt: next.attempt, again, step: s, stepStartedAt: new Date().toISOString() });
  step("install");
  writeFileSync(space, "");
  await wait(speed());
  for (const s of ["load", "failure"]) if (!stopped) {
    step(s);
    await wait(speed());
    while (s === "load" && !stopped && read(folder, "hold")) { writeFileSync(path.join(folder, "held"), String(process.pid)); await sleep(10); }
  }
  const cut = stopped;
  step("cleanup");
  await sleep(speed() / 2);
  rmSync(space);
  const failed = place.setting && read(folder, "worse") ? 100 : 20 + place.round;
  records.push({
    id: `${batch}/${name}`, batch, position: place.position, setting: place.setting, ...(place.second && { second: true as const }), ...(again && { again: true as const }), project, failure: place.failure, status: cut ? "failed" : "valid", reasons: cut ? ["stopped by SIGTERM"] : [],
    namespace: "", imageTag: "pretend", inputs: "pretend", repeat: next.repeat, attempt: next.attempt, interrupted: cut, round: place.round, plannedMomentMs: place.momentMs, actualMomentMs: place.momentMs,
    timingSensitive: false, startedAt, finishedAt: new Date().toISOString(), expectedCopies: 3, loadStartedAt: 1, failureAt: 2, victim: null, victimShutDownCleanly: null, crash: null, readyAgainSeconds: 5, recovered: true,
    markerSurvived: true, tablesCreated: 1, dataLossWarnings: 0, noisy: !again && !place.setting && (read(folder, "noisy") ?? "").split(",").includes(String(place.round)) ? ["pretend noise"] : [],
    metrics: cut ? null : { requests: 1200, failed, slow: 1, dropped: 0, p50: 2, p95: 9, p99: 20, max: 99, failureSeconds: 1, affectedSeconds: 1 } as never,
    usage: cut ? null : { [plan.settings[0]!]: { used: place.setting ? "removed" : "used", evidence: "pretend evidence" } },
    situations: { [plan.settings[0]!]: { happened: true, evidence: "pretend" } },
  });
  save(runsFile, records);
  await store(() => storeRuns(pool, [records.at(-1)!]));
}
if (stopped) leave(130);
await store(async () => {
  await storePlan(pool, plan);
  await storeRuns(pool, records);
  if (!plan.practice) await storeVerdicts(pool, plan, judgePlan(plan, records));
});
leave(0);
