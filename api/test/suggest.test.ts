// Suggesting a removal on GitHub, with a pretend GitHub. No test here can reach the real one.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { set } from "./pretend/world.ts";
import { LINE, ROOT } from "./sources.ts";

process.env.WORLD_PORT = "55438";
const { base, post, queue, results, start, until, w, worker } = await import("./pretend/harness.ts");
const { BASE, callsTo, pretendGitHub } = await import("./pretend/github.ts");
const { forbidden, suggester, verdictProblems, withoutValue } = await import("../src/suggest.ts");
const { projectInfo } = await import("../src/projects.ts");
const { changedSince, freshnessOf } = await import("../src/freshness.ts");
const { suggestInTerminal } = await import("../src/suggest-cli.ts");
const VALUES = "sample-app/chart/values.yaml";

const check = async (project: string, setting: string) => (await fetch(`${base}/api/suggestions/${project}/${setting}`)).json();
const preview = async (setting = LINE.setting, project = "sample-shop") => (await post("/api/suggestions/preview", { project, setting })).json();
const create = (id: string, setting = LINE.setting) => post("/api/suggestions/create", { project: "sample-shop", setting, id });
const writes = () => callsTo(w.folder).filter((c) => c.method !== "GET");
const full = async (setting: string, failure: string, project?: string) => { set(w.folder, "speed", "5"); worker(); return until(await start("full", setting, failure, undefined, project), (t) => t.state === "finished", 30_000); };

test("old verdicts, controls and untested lines are refused, with the reason", async () => {
  assert.match((await check("sample-shop", LINE.setting)).reasons.join(), /no test with today’s rules/);
  assert.match((await check("sample-shop", "control-unused")).reasons.join(), /control/);
  assert.match((await check("sample-shop", "memory-limit")).reasons.join(), /never tested/);
  assert.equal((await fetch(`${base}/api/suggestions/sample-shop/nothing`)).status, 404);
  const refused = await preview();
  assert.equal(refused.possible, false);
  assert.deepEqual(callsTo(w.folder), []); // GitHub was not even asked.
});

test("a line with an up-to-date NO EFFECT FOUND: preview first, then exactly that as a draft", async () => {
  set(w.folder, "noisy", "4");
  const t = await full(LINE.setting, "stall");
  set(w.folder, "noisy", "");
  assert.equal(t.verdict, "NO EFFECT FOUND");
  assert.deepEqual(t.outdated, []);
  assert.deepEqual(await check("sample-shop", LINE.setting), { possible: true, reasons: [] });
  const { suggestion: s } = await preview();
  assert.deepEqual(writes(), []);
  assert.deepEqual([s.base, s.branch, s.file], ["main", `configjury/remove-sample-shop-${LINE.setting}`, VALUES]);
  assert.deepEqual(s.diff.filter((d: { sign: string }) => d.sign === "-"), [{ sign: "-", line: LINE.line, text: LINE.code }]);
  assert.match(s.body, /repeats the app's own default/);
  assert.match(s.body, /It does not prove that the line can go/);
  assert.match(s.body, /Only this was tried: database stall/);
  // Every round, as saved, and also the first try of the round that was done again.
  const rounds = t.result!.batches[0]!.rounds, line = (name: string, r: (typeof rounds)[number]) => `| ${name} | ${r.normal.affected} | ${r.second!.affected} | ${r.changed.affected} |`;
  assert.equal(s.body.match(/^\| \d+/gm)!.length, 11);
  for (const r of rounds) assert.ok(s.body.includes(line(r.original ? `${r.round}, repeat` : String(r.round), r)));
  assert.deepEqual(rounds.filter((r) => r.original).map((r) => r.round), [4]);
  assert.ok(s.body.includes(line("4, first try, not used", rounds.find((r) => r.round === 4)!.original!)));
  assert.match(s.body, /Round 4 was done again once, because the laptop's disk or CPU was busy/);
  assert.doesNotMatch(s.body, /\/home\/|useless|safe to (delete|remove)/i);

  assert.equal((await create("0".repeat(64))).status, 409); // Not the text that was shown.
  set(w.folder, "github", "moved");
  assert.equal((await create(s.id)).status, 409); // The repository moved on since the preview.
  set(w.folder, "github", null);
  assert.deepEqual(writes(), []);

  // A double click: one draft, and the second one is refused.
  const answers = await Promise.all([create(s.id), create(s.id)]);
  assert.deepEqual(answers.map((a) => a.status).sort(), [201, 409]);
  const made = writes();
  assert.deepEqual(made.map((c) => c.method), ["POST", "PUT", "POST"]);
  assert.deepEqual(made[0]!.body, { ref: `refs/heads/${s.branch}`, sha: BASE });
  const old = readFileSync(path.join(ROOT, VALUES), "utf8");
  assert.equal(Buffer.from(made[1]!.body.content, "base64").toString(), old.replace(`${LINE.code}\n`, ""));
  assert.deepEqual(made[2]!.body, { title: s.title, body: s.body, head: s.branch, base: "main", draft: true });
  assert.ok(!callsTo(w.folder).some((c) => /merge/.test(c.where)));
  assert.match((await preview()).reasons.join(), /already suggested/);
});

test("nothing is left on GitHub if the pull request cannot be made, and other obstacles are named", async () => {
  const info = (await projectInfo("sample-shop"))!;
  const tool = suggester({ gh: pretendGitHub(w.folder), imageTag: async () => "pretend" });
  const p = await tool.preview(results.query, info, LINE.setting);
  assert.ok(p.possible);
  const before = writes().length;
  set(w.folder, "github", "pull-fails");
  await assert.rejects(tool.create(results.query, info, LINE.setting, p.suggestion.id));
  assert.deepEqual(writes().slice(before).map((c) => c.method), ["POST", "PUT", "POST", "DELETE"]);
  for (const [mood, reason] of [["no-rights", /may not write/], ["changed", /not the ones on GitHub: sample-app\/src\/config\.ts/]] as const) {
    set(w.folder, "github", mood);
    const a = await tool.preview(results.query, info, LINE.setting);
    assert.ok(!a.possible); assert.match(a.reasons.join(), reason);
  }
  set(w.folder, "github", null);
  const other = await suggester({ gh: pretendGitHub(w.folder), imageTag: async () => "another" }).preview(results.query, info, LINE.setting);
  assert.ok(!other.possible); assert.match(other.reasons.join(), /image changed since the test/);
});

test("in the terminal nothing is created without a yes", async () => {
  const tool = suggester({ gh: pretendGitHub(w.folder), imageTag: async () => "pretend" }), before = writes().length;
  const lines: string[] = [], log = console.log;
  console.log = (l: string) => lines.push(l);
  try { await suggestInTerminal("sample-shop", LINE.setting, tool, async () => false); } finally { console.log = log; }
  assert.equal(writes().length, before);
  assert.ok(lines.includes(`- ${LINE.code}`) && lines.at(-1) === "Nothing was created.");
});

test("NEEDED is never suggested, also when another up-to-date test says something else", async () => {
  set(w.folder, "worse", "yes");
  assert.equal((await full(LINE.setting, "stall")).verdict, "NEEDED");
  assert.match((await check("sample-shop", LINE.setting)).reasons.join(), /An up-to-date test says NEEDED/);
  assert.equal((await preview()).possible, false);
});

test("a line that is built into the chart is refused", async () => {
  await full("readiness-probe", "freeze", "forgeflow-items");
  assert.match((await check("forgeflow-items", "readiness-probe")).reasons.join(), /built into the chart/);
});

test("other websites cannot ask for a preview or a draft, and both are written down", async () => {
  const before = callsTo(w.folder).length;
  for (const where of ["preview", "create"]) {
    const body = { project: "sample-shop", setting: LINE.setting, id: "0".repeat(64) };
    assert.equal((await post(`/api/suggestions/${where}`, body, { Origin: "https://evil.example" })).status, 403);
    assert.equal((await post(`/api/suggestions/${where}`, body, { "X-ConfigJury": "" })).status, 403);
    for (const bad of [{ ...body, project: "../x" }, { ...body, setting: "--x" }, { ...body, setting: [LINE.setting] }, {}]) assert.equal((await post(`/api/suggestions/${where}`, bad)).status, 400);
  }
  assert.equal((await create("not-an-id")).status, 400);
  assert.equal(callsTo(w.folder).length, before);
  const log = readFileSync(path.join(w.folder, "actions.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.ok(log.some((l) => l.action === "suggest" && l.result === "created" && l.setting === LINE.setting));
  assert.ok(log.some((l) => l.action === "preview" && l.result === "not_from_here"));
  assert.equal((await queue.query("SELECT 1 FROM queue.tests WHERE state = 'waiting'")).length, 0);
});

test("security, passwords and controls are recognised by their names", () => {
  const s = (value: string, name = "x") => ({ name, value, line: null });
  for (const v of ["app.dbPassword", "auth.enabled", "securityContext.runAsNonRoot", "image.pullSecrets", "app.apiKey", "tls.minVersion", "networkPolicy.enabled", "serviceAccount.create", "app.jwtToken", "podSecurityContext.fsGroup"]) assert.ok(forbidden(s(v), null), v);
  assert.ok(forbidden(s("app.url"), { name: "URL", value: ["postgres:", "//u:p@db"].join("") }));
  assert.ok(forbidden(s("app.x"), { name: "X", valueFrom: { secretKeyRef: {} } }));
  assert.ok(forbidden(s("app.x", "control-x"), null));
  for (const v of ["app.dbPoolSize", "app.requestTimeoutMs", "replicaCount", "app.readinessProbe"]) assert.equal(forbidden(s(v), null), null, v);
});

test("every failure that suits the line must have an up-to-date NO EFFECT FOUND", () => {
  const setting = { name: "r", value: "r", line: null, failures: ["gentle", "crash"], testedWhen: null, shopKind: null } as Parameters<typeof verdictProblems>[0];
  const t = (failure: string, verdict: string, outdated: string[] = []) => ({ failure, verdict, outdated }) as unknown as Parameters<typeof verdictProblems>[1][number];
  assert.deepEqual(verdictProblems(setting, [t("gentle", "NO EFFECT FOUND"), t("crash", "NO EFFECT FOUND")]), []);
  const byOldRules = { ...t("crash", "NO EFFECT FOUND", ["the rules (version 3, now 4)"]), earlierRules: 3 };
  assert.deepEqual(verdictProblems(setting, [t("gentle", "NO EFFECT FOUND"), byOldRules]), ["The verdict for this failure was judged by earlier rules (version 3): crash. Test it again first."]);
  for (const tests of [[], [t("gentle", "NO EFFECT FOUND")], [t("gentle", "NO EFFECT FOUND"), t("crash", "NO EFFECT FOUND", ["x"])], [t("gentle", "NO EFFECT FOUND"), t("crash", "UNPROVEN")], [t("gentle", "NO EFFECT FOUND"), t("crash", "NEEDED"), t("crash", "NO EFFECT FOUND")]]) assert.equal(verdictProblems(setting, tests).length > 0, true);
});

test("only the lines of the value disappear from the file", () => {
  const text = "# top\napp:\n  a: 1 # why\n  # about b\n  b:\n    c: 2\n    d: [1,\n      2]\n  e: 3\n";
  assert.equal(withoutValue(text, "app.a")!.text, text.replace("  a: 1 # why\n", ""));
  assert.equal(withoutValue(text, "app.b")!.text, text.replace("  b:\n    c: 2\n    d: [1,\n      2]\n", ""));
  assert.equal(withoutValue(text, "app.b.d")!.text, text.replace("    d: [1,\n      2]\n", ""));
  assert.equal(withoutValue(text, "app.e")!.text, text.replace("  e: 3\n", ""));
  assert.equal(withoutValue("a: 1", "a")!.text, "");
  assert.equal(withoutValue(text, "app.z"), null);
  assert.throws(() => withoutValue("app: { a: 1, b: 2 }\n", "app.a"), /shares its line/);
});

test("a verdict is out of date after any change, and also when nothing is known", async () => {
  const info = (await projectInfo("sample-shop"))!;
  const files = { ...info.files };
  const { createHash } = await import("node:crypto");
  const rulesChecksum = createHash("sha256").update(readFileSync(path.join(ROOT, "runner/VERDICT-RULES-V4.md"))).digest("hex");
  const tested = (batch: string, before: Record<string, string>) => {
    const folder = path.join(w.folder, "results", batch);
    mkdirSync(folder); writeFileSync(path.join(folder, "inputs.json"), JSON.stringify({ files: before }));
    return { batch, imageTag: "pretend", rulesVersion: 4, rulesChecksum };
  };
  assert.deepEqual(changedSince(tested("same", files), info), []);
  assert.deepEqual(changedSince(tested("chart", { ...files, [VALUES]: "x" }), info), ["the chart or its values"]);
  const gone = { ...files }; delete gone["sample-app/chart/Chart.yaml"];
  assert.deepEqual(changedSince(tested("new-file", gone), info), ["the chart or its values"]);
  assert.deepEqual(changedSince(tested("settings", { ...files, "projects/sample-shop/configjury.yaml": "x" }), info), ["the tested settings"]);
  const same = tested("same2", files);
  assert.deepEqual(changedSince({ ...same, imageTag: "older" }, info), ["the app’s image"]);
  assert.deepEqual(changedSince({ ...same, rulesVersion: 3 }, info), ["the rules (version 3, now 4)"]);
  assert.deepEqual(changedSince({ ...same, rulesChecksum: "x" }, info), ["the text of the rules"]);
  assert.match(changedSince({ ...same, batch: "never-saved" }, info).join(), /unknown/);
  // Only the rules: said calmly, but still not up to date.
  assert.deepEqual(freshnessOf(same, info), { outdated: [], earlierRules: null });
  assert.deepEqual(freshnessOf({ ...same, rulesVersion: 3 }, info), { outdated: ["the rules (version 3, now 4)"], earlierRules: 3 });
  for (const [t, i] of [
    [{ ...same, rulesVersion: 3, imageTag: "older" }, info], [{ ...same, imageTag: "older" }, info], [{ ...same, rulesChecksum: "x" }, info],
    [{ ...same, rulesVersion: null }, info], [{ ...same, rulesVersion: 3 }, { ...info, project: null }], [{ ...same, rulesVersion: 3 }, { ...info, checked: null }],
  ] as const) { const f = freshnessOf(t, i); assert.equal(f.earlierRules, null); assert.ok(f.outdated.length > 0); }
  assert.match(changedSince(same, { ...info, checked: null }).join(), /not checked again/);
});
