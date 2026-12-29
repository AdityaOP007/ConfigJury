// Things that go wrong during a test: kills, power cuts, a cluster or database that is off.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { CLUSTER } from "../../scripts/lib.mjs";
import { database, holdInLoad, pretendRunners, read, RUNNER, set } from "./pretend/world.ts";

process.env.WORLD_PORT = "55435";
const { base, ended, nothingLeft, order, post, queue, see, start, until, w, worker } = await import("./pretend/harness.ts");

test("a cancel is not called finished while the cluster cannot be asked", async () => {
  set(w.folder, "speed", "300");
  worker();
  const id = await start("full");
  await until(id, (t) => t.current?.step === "load");
  set(w.folder, "problem", "cluster_off");
  await post(`/api/tests/${id}/cancel`);
  await until(id, (t) => t.problem?.text.includes("may still be in the cluster") === true);
  await sleep(300);
  assert.deepEqual([(await see(id)).state, (await see(id)).cancelling], ["running", true]);
  set(w.folder, "problem", null);
  await until(id, (t) => t.state === "cancelled");
});

test("a killed worker: the runner cleans up by itself, and the next worker carries on", async () => {
  set(w.folder, "speed", "100");
  const first = worker();
  const id = await start("full");
  await until(id, (t) => t.runsDone >= 2);
  await holdInLoad(w.folder); // In the middle of a run, so that there is something to interrupt.
  first.kill("SIGKILL");
  await ended(first);
  for (let i = 0; i < 100 && pretendRunners(w.folder).length > 0; i++) await sleep(50);
  nothingLeft(); // Nobody helped it.
  const left = await see(id);
  assert.deepEqual([left.state, left.workerOn, left.verdict], ["running", false, null]); // Not shown as finished.
  set(w.folder, "hold", null);
  set(w.folder, "speed", "5");
  worker();
  const t = await until(id, (x) => x.state === "finished", 30_000);
  assert.equal(t.batch, left.batch);
  assert.deepEqual([t.runsDone, t.rounds.length, t.unusable.length], [30, 10, 1]);
  assert.match(t.unusable[0]!.reason, /interrupted/);
});

test("worker and runner both killed, as in a power cut: the next worker cleans up and carries on", async () => {
  set(w.folder, "speed", "100");
  const first = worker();
  const id = await start("full");
  await until(id, (t) => t.runsDone >= 1);
  await holdInLoad(w.folder);
  const runners = pretendRunners(w.folder); // Found first: the search takes time, and a runner without its worker cleans up.
  assert.equal(runners.length, 1);
  for (const pid of [...runners, first.pid!]) process.kill(pid, "SIGKILL");
  await sleep(100);
  assert.equal(readdirSync(path.join(w.folder, "namespaces")).length, 1);
  set(w.folder, "hold", null);
  set(w.folder, "speed", "5");
  worker();
  const t = await until(id, (x) => x.state === "finished", 30_000);
  assert.equal(t.rounds.length, 10);
});

test("a test whose code changed meanwhile is marked, not continued", async () => {
  set(w.folder, "speed", "100");
  const first = worker();
  const id = await start("full");
  await until(id, (t) => t.runsDone >= 1);
  first.kill("SIGKILL");
  await ended(first);
  set(w.folder, "fail", "changed");
  worker();
  const t = await until(id, (x) => x.state !== "running");
  assert.deepEqual([t.state, t.verdict], ["interrupted", null]);
  assert.match(t.problem!.text, /code of the test changed/);
});

test("stopping the website puts the test back, and it goes on later", async () => {
  set(w.folder, "speed", "100");
  const first = worker();
  const id = await start("full");
  await until(id, (t) => t.runsDone >= 1);
  first.kill("SIGTERM");
  await ended(first);
  nothingLeft();
  const t = await see(id);
  assert.equal(t.state, "waiting");
  assert.match(t.problem!.text, /goes on from there/);
  set(w.folder, "speed", "5");
  worker();
  assert.equal((await until(id, (x) => x.state === "finished", 30_000)).batch, t.batch);
});

test("the cluster is off: the test waits, says why, and starts by itself", async () => {
  set(w.folder, "problem", "cluster_off");
  worker();
  const id = await start();
  const t = await until(id, (x) => x.problem !== null);
  assert.deepEqual([t.state, t.problem!.command], ["waiting", `docker start ${CLUSTER}-control-plane`]);
  set(w.folder, "problem", null);
  await until(id, (x) => x.state === "finished");
});

test("the database goes off during a test and comes back", async () => {
  set(w.folder, "speed", "400");
  worker();
  const id = await start();
  await until(id, (t) => t.current?.step === "load");
  try {
    await database(w, "stop");
    const off = await fetch(`${base}/api/tests/${id}`);
    assert.deepEqual([off.status, (await off.json()).error], [503, "database_off"]);
    assert.equal((await post("/api/tests", order())).status, 503);
  } finally {
    await database(w, "start"); // Always, so that a failure here does not fail the tests after it too.
  }
  assert.equal((await fetch(`${base}/api/tests/${id}`)).status, 200); // The database is ready, so the first answer must work.
  const t = await until(id, (x) => x.state === "finished", 30_000);
  assert.equal(t.runsDone, 2); // "Finished" means that everything is stored.
});

test("a runner that was started by hand makes the queue wait", async () => {
  set(w.folder, "speed", "300");
  const hand = spawn(process.execPath, [RUNNER, w.folder, "judge", "--setting", "replicas", "--failure", "crash", "--rounds", "1", "--batch", "web-999-20261226T000000"], { env: { ...process.env, ...w.env }, stdio: ["pipe", "ignore", "ignore"] });
  for (let i = 0; i < 100 && !read(w.folder, "results/.lock"); i++) await sleep(20);
  worker();
  const id = await start();
  await until(id, (t) => t.problem?.text.includes("Another test runner") === true);
  await ended(hand);
  await until(id, (t) => t.state === "finished");
});

test("a runner that always fails is tried three times, and its raw error is not shown", async () => {
  set(w.folder, "fail", "always");
  worker();
  const t = await until(await start(), (x) => x.state === "failed");
  assert.match(t.problem!.text, /three times/);
  assert.doesNotMatch(JSON.stringify(t), /secret|kubectl/);
});
