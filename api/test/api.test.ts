import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createApp } from "../src/app.ts";
import { connect, isOff, readerPassword, type Query } from "../src/database.ts";
import { checkForSecrets, DEMO, exportDemo } from "../src/export.ts";
import { notes, readSettingsFile } from "../src/files.ts";
import { agreed, allSettings } from "../src/results.ts";
import { BATCHES, ROOT, text } from "./sources.ts";

const database = connect();
const servers: http.Server[] = [];
after(async () => { servers.forEach((s) => s.close()); await database.close(); });
async function start(query: Query): Promise<string> {
  const server = createApp(query).listen(0, "127.0.0.1");
  servers.push(server);
  await new Promise((r) => server.once("listening", r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
const live = await start(database.query);
const get = async (where: string, base = live) => {
  const response = await fetch(base + where);
  return { status: response.status, text: await response.text(), headers: response.headers };
};

test("the four kinds of answers work", async () => {
  for (const where of ["/api/settings", "/api/settings/replicas", "/api/batches", `/api/runs/${BATCHES[3]}/51-freeze-normal`]) {
    const answer = await get(where);
    assert.equal(answer.status, 200, where);
    assert.match(answer.headers.get("content-type")!, /json/);
  }
});

test("pages that ask at the same moment share one reading of the chart", async () => {
  // A second copy of the module knows nothing yet, like a website that has just started.
  const { projectInfo }: typeof import("../src/projects.ts") = await import(`../src/projects.ts?${"new"}`);
  const [first, ...others] = await Promise.all([1, 2, 3].map(() => projectInfo("sample-shop")));
  assert.equal(first!.facts!.settings.length > 0, true);
  for (const other of [...others, await projectInfo("sample-shop")]) assert.equal(other === first, true);
});

test("a busy database is not called off, and one that does not answer still is", async () => {
  // 24 questions of half a second for 4 connections: the last ones wait longer than a connection may take.
  const busy = connect();
  try {
    await Promise.all(Array.from({ length: 24 }, () => busy.query("SELECT pg_sleep(0.5)")));
  } finally { await busy.close(); }
  // Something listens, but it never says a word.
  const sockets: net.Socket[] = [];
  const silent = net.createServer((s) => { sockets.push(s); s.on("error", () => {}); }).listen(0, "127.0.0.1");
  await new Promise((r) => silent.once("listening", r));
  const off = connect((silent.address() as AddressInfo).port), asked = Date.now();
  try {
    await assert.rejects(off.query("SELECT 1"), (error) => isOff(error));
    assert.ok(Date.now() - asked < 4000);
  } finally { sockets.forEach((s) => s.destroy()); silent.close(); await off.close(); }
});

test("bad names are refused before the database is asked", async () => {
  let asked = 0;
  const base = await start(async () => { asked++; return []; });
  for (const name of ["'; DROP TABLE runs; --", "replicas' OR '1'='1", "REPLICAS", "a".repeat(300), "../../runner/.env", "%00"]) {
    assert.equal((await get(`/api/settings/${encodeURIComponent(name)}`, base)).status, 400, name);
  }
  for (const where of ["/api/runs/x/01-a", `/api/runs/${BATCHES[0]}/${encodeURIComponent("01-a' OR true --")}`, "/api/settings/%E0%A4%A"]) {
    assert.equal((await get(where, base)).status, 400, where);
  }
  assert.equal(asked, 0);
});

test("unknown names give 404", async () => {
  for (const where of ["/api/settings/nothing-here", `/api/runs/${BATCHES[0]}/99-nothing`, "/api/nothing", "/api"]) assert.equal((await get(where)).status, 404, where);
});

test("only reading is possible", async () => {
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) assert.equal((await fetch(`${live}/api/settings`, { method })).status, 405);
  // A path of its own for each attempt: the settings of the user, and then its missing rights.
  const writes = ["DELETE FROM verdicts", "UPDATE runs SET failed = 0", "INSERT INTO batches VALUES ('x', now(), 'x')", "DROP TABLE runs", "CREATE TABLE x (a int)"];
  for (const sql of writes) {
    await assert.rejects(database.query(sql), /read-only transaction|permission denied|must be owner/, sql);
    await assert.rejects(database.query(`SET default_transaction_read_only = off; SET transaction_read_only = off; ${sql}`), /permission denied|must be owner|read-only|read-write mode/, sql);
  }
  const [rights] = await database.query<{ n: number }>(`SELECT count(*)::int AS n FROM information_schema.role_table_grants WHERE grantee = 'configjury_reader' AND privilege_type <> 'SELECT'`);
  assert.equal(rights!.n, 0);
  const [role] = await database.query("SELECT rolsuper, rolcreatedb, rolcreaterole, rolbypassrls, rolreplication FROM pg_roles WHERE rolname = current_user");
  assert.deepEqual(Object.values(role!), [false, false, false, false, false]);
});

test("errors never show details", async () => {
  const cases: [unknown, number, string][] = [
    [Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:55432"), { code: "ECONNREFUSED" }), 503, "database_off"],
    [Object.assign(new Error("terminating connection"), { code: "57P01" }), 503, "database_off"],
    [new Error(`password authentication failed: ${readerPassword()}`), 500, "internal"],
  ];
  const log = console.error;
  console.error = () => {};
  try {
    for (const [error, status, code] of cases) {
      const answer = await get("/api/settings", await start(async () => { throw error; }));
      assert.equal(answer.status, status);
      assert.deepEqual(Object.keys(JSON.parse(answer.text)), ["error", "message"]);
      assert.equal(JSON.parse(answer.text).error, code);
      assert.doesNotMatch(answer.text, /ECONN|127\.0|terminating|authentication|node_modules|at /);
      assert.ok(!answer.text.includes(readerPassword()!));
    }
  } finally { console.error = log; }
});

test("a database that is really off gives the plain answer", async () => {
  const off = connect(1); // Nothing listens on port 1.
  assert.equal(JSON.parse((await get("/api/settings", await start(off.query))).text).error, "database_off");
  await off.close();
});

test("other websites cannot use the API", async () => {
  const status = await new Promise((resolve) => http.get(`${live}/api/settings`, { headers: { Host: "evil.example" } }, (r) => { r.resume(); resolve(r.statusCode); }));
  assert.equal(status, 403);
  const { headers } = await get("/api/settings");
  assert.equal(headers.get("access-control-allow-origin"), null);
  assert.equal(headers.get("x-powered-by"), null);
  assert.match(headers.get("content-security-policy")!, /default-src 'none'/);
});

test("no answer contains a secret or an internal name", async () => {
  const names = readSettingsFile().settings.map((s) => `/api/settings/${s.name}`);
  for (const where of ["/api/settings", "/api/batches", `/api/runs/${BATCHES[3]}/51-freeze-normal`, ...names]) {
    checkForSecrets(where, JSON.stringify(JSON.parse((await get(where)).text), null, 1), [readerPassword()!]);
  }
  assert.throws(() => checkForSecrets("x", `"${readerPassword()}"`, [readerPassword()!]));
  assert.throws(() => checkForSecrets("x", ["postgres", "//a:b@c"].join(":"), []));
});

test("batches that disagree never get a verdict", async () => {
  assert.equal(agreed(["NEEDED", "UNPROVEN"]), "BATCHES DISAGREE");
  assert.equal(agreed(["NEEDED", "NEEDED"]), "NEEDED");
  assert.equal(agreed([]), "UNPROVEN");
  const empty = await allSettings(async () => []);
  assert.deepEqual(empty.settings, []); // An empty database is not nine times "Unproven".
});

test("the notes match the files they name", () => {
  const flat = (file: string) => text(file).replace(/\s+/g, " ");
  const v1 = flat("runner/VERDICT-RULES.md"), v2 = flat("runner/VERDICT-RULES-V2.md"), report = flat("runner/REPORT-3B.md");
  assert.match(v1, /at least \*\*10 more\*\* affected requests/);
  assert.match(v2, /\| Gentle removal, sudden crash \| 10, as in version 1 \| \| Freeze, stall \| 40 \|/);
  assert.deepEqual([notes.limits["1"]!.gentle, notes.limits["1"]!.crash, notes.limits["2"]!.freeze, notes.limits["2"]!.stall], [10, 10, 40, 40]);
  assert.match(report, /The slipped run:\*\* batch 2, run 51, the normal copy .* after 22 seconds, not 32/);
  assert.deepEqual(Object.keys(notes.slippedRuns), [`${BATCHES[3]}/51-freeze-normal`]);
  assert.match(notes.settings["memory-limit"]!.untested!.text, /46 MB of 256/);
  assert.match(report, /Most memory used here by one copy: 46 MB of 256/);
  assert.match(notes.settings["cpu-limit"]!.untested!.text, /59 of the 80 freeze runs/);
  assert.match(report, /slowed the app in 59 of the 80 freeze runs/);
  assert.match(v2, /locked for 15 seconds/);
  for (const [file, ids] of [["runner/REPORT-3A.md", BATCHES.slice(0, 2)], ["runner/REPORT-3B.md", BATCHES.slice(2)]] as const) {
    for (const id of ids) { assert.equal(notes.batches[id]!.report, file); assert.ok(text(file).includes(id)); }
  }
});

test("the settings file is the one that was tested", () => {
  const sha = createHash("sha256").update(text("api/tested-values.yaml")).digest("hex");
  assert.equal(sha, notes.testedFile.sha256);
  // The raw results are not in Git, so another computer does not have them.
  for (const id of BATCHES) {
    const file = path.join(ROOT, "runner/results", id, "inputs.json");
    if (existsSync(file)) assert.equal(JSON.parse(readFileSync(file, "utf8")).files["sample-app/chart/values.yaml"], sha);
  }
  assert.deepEqual(readSettingsFile().settings.map((s) => [s.key, s.firstLine, s.lastLine]), [
    ["memoryLimit", 9, 9], ["cpuLimit", 10, 10], ["livenessProbe", 11, 17], ["readinessProbe", 18, 24], ["replicas", 25, 25],
    ["dbPoolSize", 26, 26], ["requestTimeoutMs", 27, 27], ["controlOrdersEnabled", 30, 30], ["controlUnused", 32, 32]]);
});

test("no text calls a line useless or safe to delete", () => {
  for (const s of Object.values(notes.settings)) assert.doesNotMatch(JSON.stringify(s), /useless|safe to (delete|remove)/i);
});

const results = (json: string) => JSON.parse(json, (key, value) => (["outdated", "earlierRules", "current", "gone", "sameAsTested"].includes(key) ? undefined : value));
test("the export is repeatable, and the saved files are up to date", async () => {
  const folder = mkdtempSync(path.join(tmpdir(), "configjury-"));
  try {
    const first = await exportDemo(path.join(folder, "a")), second = await exportDemo(path.join(folder, "b"));
    const [{ n }] = await database.query<{ n: number }>("SELECT count(*)::int AS n FROM verdicts WHERE failure <> 'overall' AND batch_id LIKE 'hand-%'") as [{ n: number }];
    // Nine lines, three lists, a page for each of the three projects, and each later test of the shop and the four of the others.
    assert.equal(first.length, 9 + 3 + 3 + n + 4);
    assert.deepEqual(first, second);
    for (const file of first) {
      const a = readFileSync(path.join(folder, "a", file), "utf8");
      assert.equal(a, readFileSync(path.join(folder, "b", file), "utf8"), file);
      const saved = readFileSync(path.join(DEMO, file), "utf8");
      if (readSettingsFile().sameAsTested) assert.equal(a, saved, `${file} is old. Run: pnpm run export`);
      // After a merged suggestion, what is out of date differs until the next export. The results never do.
      else assert.deepEqual(results(a), results(saved), file);
    }
  } finally { rmSync(folder, { recursive: true }); }
});

test("the results in Git are the ones in the database", async () => {
  const { checkText, FILE, readAll } = await import("../../scripts/saved-results.mjs");
  assert.ok(gunzipSync(readFileSync(FILE)).toString("utf8") === await readAll(), "api/test/saved is old. Run: node scripts/saved-results.mjs save");
  assert.throws(() => checkText(`see ${["", "home", "someone"].join("/")}`));
  assert.throws(() => checkText("abc my-secret def", ["my-secret"]));
});
