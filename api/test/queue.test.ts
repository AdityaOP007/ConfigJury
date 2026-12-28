// The queue and the worker, with a pretend runner and a throwaway database.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { pretendRunners, set } from "./pretend/world.ts";

process.env.WORLD_PORT = "55433";
const { base, nothingLeft, order, post, queue, results, see, start, until, w, worker } = await import("./pretend/harness.ts");

test("tests run one at a time, in the order in which they were started", async () => {
  const ids = [await start(), await start("quick", "replicas", "crash"), await start("quick", "liveness-probe", "freeze")];
  assert.deepEqual(await Promise.all(ids.map(async (id) => (await see(id)).ahead)), [0, 1, 2]);
  worker();
  const done = [];
  for (const id of ids) done.push(await until(id, (t) => t.state === "finished"));
  for (let i = 1; i < done.length; i++) assert.ok(done[i]!.startedAt! >= done[i - 1]!.finishedAt!, "they overlapped");
});

test("a quick look shows a difference and never a verdict", async () => {
  worker();
  const t = await until(await start(), (x) => x.state === "finished");
  assert.deepEqual([t.runsDone, t.runsPlanned, t.rounds.length, t.verdict, t.result], [2, 2, 1, null, null]);
  assert.equal(t.rounds[0]!.extra, t.rounds[0]!.changed!.affected - t.rounds[0]!.normal!.affected);
  assert.deepEqual(await results.query("SELECT 1 FROM verdicts WHERE batch_id = $1", [t.batch]), []);
});

test("a full test shows the saved verdict, beside the original one, and replaces nothing", async () => {
  // Both original batches say that control-unused has no effect. The pretend test now says the opposite.
  set(w.folder, "worse", "yes");
  set(w.folder, "speed", "5");
  worker();
  const t = await until(await start("full"), (x) => x.state === "finished", 30_000);
  const [saved] = await results.query("SELECT verdict, reason FROM verdicts WHERE batch_id = $1 AND failure = 'stall'", [t.batch]);
  assert.deepEqual([t.verdict, t.result!.batches[0]!.reason, t.original, t.sameCode], [saved!.verdict, saved!.reason, "NO EFFECT FOUND", false]);
  const settings = await (await fetch(`${base}/api/settings`)).json();
  const line = settings.settings.find((s: { name: string }) => s.name === "control-unused");
  assert.deepEqual([line.verdict, line.laterDiffers], ["NO EFFECT FOUND", saved!.verdict === "NO EFFECT FOUND" ? [] : ["stall"]]);
  assert.notEqual(saved!.verdict, "NO EFFECT FOUND");
  const page = await (await fetch(`${base}/api/settings/control-unused`)).json();
  assert.equal(page.overall.length, 4); // Only the original batches.
  assert.deepEqual(page.later.map((l: { id: number }) => l.id), [t.id]);
  assert.ok(!(await (await fetch(`${base}/api/batches`)).json()).batches.some((b: { id: string }) => b.id.startsWith("web-")));
});

test("a noisy round is done again, the repeat counts, and the original is still shown", async () => {
  set(w.folder, "noisy", "4,7");
  set(w.folder, "speed", "5");
  worker();
  const t = await until(await start("full"), (x) => x.state === "finished", 30_000);
  set(w.folder, "noisy", "");
  assert.deepEqual([t.runsDone, t.runsPlanned, t.rounds.length], [36, 36, 10]);
  assert.deepEqual(t.rounds.filter((r) => r.again).map((r) => r.round).sort(), [4, 7]);
  const [b] = t.result!.batches;
  assert.deepEqual([b!.badRounds, b!.repeats], [0, 2]);
  const four = b!.rounds.find((r) => r.round === 4)!;
  assert.match(four.normal.run, /-again$/);
  assert.equal(four.original!.normal.noisy, "pretend noise");
  assert.equal(b!.rounds.filter((r) => r.original).length, 2);
  const get = async (run: string) => (await fetch(`${base}/api/runs/${run}`)).json();
  assert.equal((await get(four.normal.run)).replaced, false);
  assert.equal((await get(four.original!.normal.run)).replaced, true);
  assert.equal((await get(b!.rounds.find((r) => r.round === 5)!.normal.run)).replaced, false);
});

test("another project: its results stay in tables of its own, and the shop does not change", async () => {
  const all = async () => Promise.all(["/api/settings", "/api/batches", "/api/settings/replicas"].map(async (where) => (await fetch(base + where)).text()));
  const shop = await all();
  set(w.folder, "worse", "yes");
  set(w.folder, "speed", "5");
  worker();
  const id = await start("full", "replicas", "crash", undefined, "forgeflow-items");
  const t = await until(id, (x) => x.state === "finished", 30_000);
  assert.deepEqual([t.project, t.projectTitle, t.verdict, t.original, t.runsPlanned, t.rounds.length], ["forgeflow-items", "ForgeFlow service (items)", "NEEDED", null, 30, 10]);
  assert.ok(t.rounds.every((r) => r.second && r.normal && r.second.run !== r.normal.run));
  assert.deepEqual(await results.query("SELECT 1 FROM batches WHERE id = $1", [t.batch]), []); // Not among the shop's.
  assert.deepEqual(await all(), shop);
  const get = async (where: string) => { const r = await fetch(`${base}/api/projects${where}`); return { status: r.status, body: await r.json() }; };
  const page = (await get("/forgeflow-items")).body;
  assert.deepEqual(page.tests.map((x: { batch: string }) => x.batch), [t.batch]);
  const { body } = await get(`/forgeflow-items/results/${t.batch}`);
  assert.deepEqual([body.verdict, body.rulesVersion, body.result.limit, body.result.limitSource, body.result.batches[0].badRounds], ["NEEDED", 4, 10, "runner/VERDICT-RULES-V4.md", 0]);
  assert.equal((await get(`/forgeflow-items/runs/${t.rounds[0]!.second!.run}`)).status, 200);
  assert.equal((await get(`/sample-shop/results/${t.batch}`)).status, 404);
  assert.equal((await fetch(`${base}/api/runs/${t.rounds[0]!.normal!.run}`)).status, 404);
  const history = async (project: string) => (await (await fetch(`${base}/api/tests?project=${project}`)).json()).tests.map((x: { id: number }) => x.id);
  assert.ok((await history("forgeflow-items")).includes(id) && !(await history("sample-shop")).includes(id));
  for (const [where, status] of [["/nothing", 404], ["/..%2Fapi", 404], ["/podinfo/results/x", 400]] as const) assert.equal((await get(where)).status, status, where);
});

test("a double click gives one test, and two tests at once both wait their turn", async () => {
  const same = order();
  const answers = await Promise.all([1, 2, 3, 4].map(async () => (await (await post("/api/tests", same)).json()).id));
  assert.equal(new Set(answers).size, 1);
  const [a, b] = await Promise.all([start(), start()]);
  assert.notEqual(a, b);
});

test("the queue never holds more than ten, even with many starts at once", async () => {
  const codes = await Promise.all(Array.from({ length: 16 }, async () => (await post("/api/tests", order())).status));
  assert.equal(codes.filter((c) => c === 201).length, 10);
  assert.equal(codes.filter((c) => c === 409).length, 6);
});

test("PostgreSQL refuses a second running test and a second worker", async () => {
  const [a, b] = [await start(), await start()];
  await queue.query("UPDATE queue.tests SET state = 'running' WHERE id = $1", [a]);
  await assert.rejects(queue.query("UPDATE queue.tests SET state = 'running' WHERE id = $1", [b]), /one_running_test/);
  await queue.query("UPDATE queue.tests SET state = 'waiting' WHERE id = $1", [a]);
  set(w.folder, "speed", "100");
  worker(); worker();
  await until(a, (t) => t.state === "running" && t.current !== null);
  for (let i = 0; i < 40; i++) { assert.ok(pretendRunners(w.folder).length <= 1); await sleep(20); }
  assert.equal((await until(a, (t) => t.state === "finished")).unusable.length, 0);
});

for (const step of ["install", "load", "failure", "cleanup"] as const) {
  test(`cancel during "${step}" leaves nothing behind`, async () => {
    set(w.folder, "speed", "300");
    worker();
    const id = await start("full");
    await until(id, (t) => t.current?.step === step);
    assert.equal((await post(`/api/tests/${id}/cancel`)).status, 202);
    const t = await until(id, (x) => x.state !== "running");
    assert.equal(t.state, "cancelled");
    assert.equal(t.verdict, null);
    nothingLeft(); // At the moment when the page says "cancelled", not some time later.
    assert.equal((await post(`/api/tests/${id}/cancel`)).status, 409);
  });
}

test("a development test is labelled, and only that one", async () => {
  const [a, b] = [await start(), await start()];
  await queue.query("UPDATE queue.tests SET development = true WHERE id = $1", [a]);
  assert.deepEqual([(await see(a)).development, (await see(b)).development], [true, false]);
});

test("a waiting test can be cancelled, and never starts", async () => {
  const id = await start();
  await post(`/api/tests/${id}/cancel`);
  worker();
  const next = await start();
  await until(next, (t) => t.state === "finished");
  const t = await see(id);
  assert.deepEqual([t.state, t.startedAt, t.batch], ["cancelled", null, null]);
});

test("the battery is only a warning", async () => {
  set(w.folder, "battery", "yes");
  set(w.folder, "speed", "200");
  worker();
  assert.equal((await until(await start(), (t) => t.current !== null)).onBattery, true);
});
