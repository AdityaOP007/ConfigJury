// Who may start and cancel tests, and with which names.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { TestsAnswer } from "../src/types.ts";
import { REPEATS } from "./sources.ts";
import { pretendMachine, read } from "./pretend/world.ts";

process.env.WORLD_PORT = "55436";
const { base, order, post, queue, results, see, start, until, w, worker } = await import("./pretend/harness.ts");
const [{ createApp }, { QUEUER, READER, readPassword }] = await Promise.all([import("../src/app.ts"), import("../src/database.ts")]);

const count = async () => (await queue.query<{ n: number }>("SELECT count(*)::int AS n FROM queue.tests"))[0]!.n;

test("requests from another website are refused, for start and for cancel", async () => {
  const id = await start(), before = await count();
  const attacks: Record<string, string>[] = [
    { Origin: "https://evil.example" }, { Origin: "null" }, { Origin: "" }, { Origin: "http://127.0.0.1:3000" }, { Origin: base.replace("http:", "https:") },
    { Origin: base.replace("127.0.0.1", "localhost") }, { "Sec-Fetch-Site": "cross-site" }, { "Sec-Fetch-Site": "same-site" }, { "X-ConfigJury": "" }, { "Content-Type": "text/plain" }, { "Content-Type": "application/x-www-form-urlencoded" },
  ];
  for (const headers of attacks) for (const [where, body] of [["/api/tests", order()], [`/api/tests/${id}/cancel`, {}]] as const) {
    const r = await post(where, body, headers);
    assert.equal(r.status, 403, `${where} ${JSON.stringify(headers)}`);
    assert.equal(r.headers.get("access-control-allow-origin"), null);
  }
  // A name that another website points at this computer. fetch() would not let us choose the Host header.
  const status = await new Promise((resolve) => {
    const r = http.request(`${base}/api/tests`, { method: "POST", headers: { Host: "evil.example", Origin: "http://evil.example", "Content-Type": "application/json", "X-ConfigJury": "1" } }, (a) => { a.resume(); resolve(a.statusCode); });
    r.end(JSON.stringify(order()));
  });
  assert.equal(status, 403);
  assert.equal((await fetch(`${base}/api/tests`, { method: "OPTIONS", headers: { Origin: "https://evil.example", "Access-Control-Request-Method": "POST" } })).status, 405);
  assert.equal(await count(), before);
  assert.equal((await see(id)).state, "waiting");
});

test("only known names are accepted", async () => {
  const before = await count();
  const bad: unknown[] = [
    order("quick", "memory-limit", "crash"), order("quick", "cpu-limit", "freeze"), order("quick", "replicas", "freeze"), order("quick", "--resume", "crash"), order("quick", "replicas; rm -rf /", "crash"),
    order("quick", "replicas", "none"), order("practice"), order("quick", "replicas", "crash", undefined, "nothing-here"), order("quick", "replicas", "crash", undefined, "../sample-app"), order("quick", "control-unused", "stall", undefined, "forgeflow-items"), { ...order(), project: ["sample-shop"] }, order("quick", "replicas", "crash", "1"), { ...order(), extra: 1 }, { ...order(), setting: ["replicas"] }, { ...order(), setting: "constructor" }, [], null, "x", "{", `{"a":"${"x".repeat(2000)}"}`,
  ];
  for (const body of bad) assert.equal((await post("/api/tests", body)).status, 400, JSON.stringify(body));
  for (const id of ["0", "01", "99999999999"]) assert.equal((await post(`/api/tests/${id}/cancel`)).status, 400, id);
  assert.equal((await post("/api/tests/12345678/cancel")).status, 404);
  assert.equal((await post("/api/settings", {})).status, 405);
  assert.equal(await count(), before);
  // Even a name that got into the queue some other way is not given to the runner.
  await queue.query("INSERT INTO queue.tests (request_id, kind, setting, failure) VALUES ($1, 'quick', '--watched', 'crash')", [randomUUID()]);
  worker();
  const [{ id }] = await queue.query<{ id: number }>("SELECT max(id)::int AS id FROM queue.tests") as [{ id: number }];
  assert.equal((await until(id, (t) => t.state === "failed")).batch, null);
});

test("each database user can only do its own work", async () => {
  for (const sql of ["SELECT 1 FROM runs", "SELECT 1 FROM verdicts", "UPDATE verdicts SET verdict = 'NEEDED'", "DELETE FROM batches", "DELETE FROM queue.tests", "TRUNCATE queue.tests", "DROP TABLE queue.tests", "CREATE TABLE queue.x (a int)", "CREATE TABLE public.x (a int)"]) {
    await assert.rejects(queue.query(sql), /permission denied|must be owner/, sql);
  }
  for (const sql of ["SELECT 1 FROM queue.tests", "INSERT INTO queue.tests (request_id, kind, setting, failure) VALUES (gen_random_uuid(), 'quick', 'replicas', 'crash')", "UPDATE verdicts SET verdict = 'NEEDED'"]) await assert.rejects(results.query(sql), /permission denied|read-only/, sql);
  assert.notEqual(readPassword(QUEUER), readPassword(READER));
});

test("every start and cancel is written down, also refused ones, and nothing else from the request", async () => {
  const lines = () => (read(w.folder, "actions.log") ?? "").trim().split("\n").map((l) => JSON.parse(l));
  const before = lines().length;
  const id = await start("quick", "replicas", "crash", undefined, "forgeflow-items");
  await post(`/api/tests/${id}/cancel`);
  await post(`/api/tests/${id}/cancel`);
  await post("/api/tests", { ...order(), setting: "my-secret-password" });
  await post("/api/tests", order(), { Origin: "https://evil.example", Cookie: "session=my-secret-password" });
  await post("/api/tests/12345678/cancel");
  const mine = lines().slice(before);
  const about = { test: id, project: "forgeflow-items", setting: "replicas", failure: "crash", kind: "quick" };
  assert.deepEqual(mine.map(({ time, ...rest }) => (assert.ok(Math.abs(Date.parse(time) - Date.now()) < 10_000), rest)), [
    { action: "start", result: "queued", ...about }, { action: "cancel", result: "accepted", ...about }, { action: "cancel", result: "already_over", ...about },
    { action: "start", result: "bad_input" }, { action: "start", result: "not_from_here" }, { action: "cancel", result: "not_found", test: 12345678 }]);
  assert.doesNotMatch(read(w.folder, "actions.log")!, /my-secret-password|evil/);
  assert.equal(statSync(path.join(w.folder, "actions.log")).mode & 0o777, 0o600);
});

test("without a queue there is no route to start anything", async () => {
  const s = createApp(results.query).listen(0, "127.0.0.1");
  await new Promise((r) => s.once("listening", r));
  const other = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  assert.equal((await fetch(`${other}/api/tests`)).status, 404);
  assert.equal((await fetch(`${other}/api/tests`, { method: "POST", headers: { Origin: other, "X-ConfigJury": "1", "Content-Type": "application/json" }, body: JSON.stringify(order()) })).status, 405);
  s.close();
});

test("the list of choices leaves out the memory and CPU limits, with a reason", async () => {
  const { choices } = await (await fetch(`${base}/api/tests`)).json() as TestsAnswer;
  const pool = REPEATS[0]!.line > 0 ? ["stall"] : [], timeout = REPEATS[1]!.line > 0 ? ["stall"] : []; // Nothing can be tested once the line is gone.
  assert.deepEqual(Object.fromEntries(choices.map((c) => [c.setting, c.failures.map((f) => f.failure)])), {
    "memory-limit": [], "cpu-limit": [], "liveness-probe": ["freeze"], "readiness-probe": ["freeze"], "replicas": ["gentle", "crash"], "db-pool-size": pool, "request-timeout": timeout,
    "control-orders-enabled": ["gentle", "crash"], "control-unused": ["gentle", "crash", "freeze", "stall"] });
  for (const c of choices) assert.equal(c.cannotStart !== null, c.failures.length === 0);
  for (const f of choices.flatMap((c) => c.failures)) assert.ok(f.quickSeconds > 120 && f.quickSeconds < 360 && f.fullSeconds > 1500 && f.fullSeconds < 5200, JSON.stringify(f));
});

test("the pretend computer describes the same things as the real one", async () => {
  const { thisComputer, isWorkingRunner } = await import("../src/machine.ts");
  assert.deepEqual(Object.keys(pretendMachine(w.folder)).sort(), Object.keys(thisComputer).sort());
  // GitHub Actions has no cluster. Everywhere else a missing cluster is a failure.
  if (!process.env.CONFIGJURY_NO_CLUSTER) {
    assert.equal(await thisComputer.problem(), null);
    assert.ok(Array.isArray(await thisComputer.leftovers())); // A real test may be running now.
  }
  assert.equal(isWorkingRunner(["node", "runner/src/cli.ts", "judge"]), true);
  assert.equal(isWorkingRunner(["node", "runner/src/cli.ts", "report"]), false);
  assert.equal(isWorkingRunner(["node", "runner/src/app-cli.ts", "check", "podinfo"]), true); // It uses the cluster too.
  assert.equal(isWorkingRunner(["node", "runner/src/app-cli.ts", "list"]), false);
  assert.equal(isWorkingRunner(["sh", "-c", "node runner/src/cli.ts judge"]), false);
});
