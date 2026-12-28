// Other apps: their file, their chart, their limits and their safety.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { ROOT } from "../../scripts/lib.mjs";
import { isRight, maskFor, withNames } from "../src/app.ts";
import { readFacts, render, withoutSecrets } from "../src/chart.ts";
import { schemaOf } from "../src/database.ts";
import { beatOf, planRuns } from "../src/plan.ts";
import { loadProject, readProject, spread } from "../src/project.ts";
import { judgePlan } from "../src/rounds.ts";
import type { RunRecord } from "../src/run.ts";
import { refusals } from "../src/safety.ts";
import { judgeFailure, limitFor, rulesFor, type Round } from "../src/verdict.ts";

const FOLDER = path.join(ROOT, "projects/demo-app");
const GOOD = `
name: demo-app
chart: { path: ./chart, values: ./values.yaml }
image: { build: ./service, name: my/demo }
app: { deployment: demo, service: demo, port: 8000, ready: /ready }
secrets:
  demo-db: { PASSWORD: { env: DEMO_PASSWORD }, KEY: random }
visitors:
  - { name: home, share: 2, get: /, expect: { status: 200 } }
  - { name: read, share: 1, get: "/items/{marker}", expect: { status: 200, json: { name: marker } } }
marker:
  save: { post: /items, json: { name: marker }, id: id }
  read: { get: "/items/{marker}" }
settings:
  - { name: replicas, value: replicas, failures: [crash] }
  - { name: ready, line: readinessProbe, failures: [freeze] }
`;
const problem = (from: string | RegExp, to: string) => {
  const text = GOOD.replace(from, to);
  assert.notEqual(text, GOOD, `nothing was replaced: ${from}`);
  try {
    readProject(text, FOLDER);
  } catch (error) {
    return (error as Error).message;
  }
  return "no problem";
};

test("a good project file is understood", () => {
  const p = readProject(GOOD, FOLDER);
  assert.deepEqual([p.name, p.isShop, p.order, p.marker!.read.path, p.settings.map((s) => s.failures)], ["demo-app", false, ["home", "read", "home"], "/items/{marker}", [["crash"], ["freeze"]]]);
  assert.deepEqual(p.secrets, { "demo-db": { PASSWORD: { env: "DEMO_PASSWORD" }, KEY: "random" } });
});

test("a password in the file is refused, and not repeated in the message", () => {
  const message = problem("{ env: DEMO_PASSWORD }", "hunter2-real-password");
  assert.match(message, /Never write a password in this file/);
  assert.doesNotMatch(message, /hunter2/);
});

test("mistakes in the file are named", () => {
  assert.match(problem("[crash]", "[stall]"), /works only in ConfigJury's own sample shop/);
  assert.match(problem("[crash]", "[explode]"), /unknown failure "explode"/);
  assert.match(problem("ready: /ready", "redy: /ready"), /unknown name "redy"/);
  assert.match(problem(", expect: { status: 200 } }", " }"), /a wrong answer would count as right/);
  assert.match(problem("build: ./service, name: my/demo", 'pull: "nginx:latest"'), /its checksum/);
  assert.match(problem("path: ./chart", "oci: oci://example.com/x, version: 1.0.0"), /sha256/);
  assert.match(problem("name: demo-app", "name: other"), /They must be the same/);
  assert.match(problem("name: ready, line: readinessProbe", "name: replicas, line: readinessProbe"), /same name/);
  assert.match(problem(/marker:\n.*\n.*\n/, ""), /there is no "marker"/);
  assert.match(problem("line: readinessProbe", "line: command"), /not valid/);
});

test("visitors are spread by their shares, always in the same way", () => {
  const order = spread([{ name: "a", share: 50 }, { name: "b", share: 30 }, { name: "c", share: 20 }]);
  assert.deepEqual([order.length, order.filter((n) => n === "a").length, order.filter((n) => n === "b").length], [10, 5, 3]);
});

test("the sample shop, through its own file, gets the same visitors, lines and moments as before", async () => {
  const shop = await loadProject("sample-shop"), facts = await readFacts(shop);
  assert.deepEqual([facts.copies, facts.readiness, facts.liveness], [3, { periodSeconds: 5, timeoutSeconds: 3, failureThreshold: 2 }, { periodSeconds: 10, timeoutSeconds: 2, failureThreshold: 3 }]);
  assert.equal(facts.settings.length + facts.gone.length, 9);
  const old = JSON.parse(readFileSync(path.join(ROOT, "runner/test/shop-visitors.json"), "utf8"));
  assert.deepEqual(shop.order, old.order);
  assert.deepEqual(planRuns("x", { freeze: ["readiness-probe"] }, 10), planRuns("x", { freeze: ["readiness-probe"] }, 10, { beat: beatOf(facts) }));
});

test("the limits of version 3 follow from the probes, and give the shop's old limits", async () => {
  const shop = await readFacts(await loadProject("sample-shop"));
  assert.deepEqual(["gentle", "crash", "freeze", "stall"].map((f) => limitFor(shop, f)), [10, 10, 40, 40]);
  const podinfo = { ...shop, copies: 3, readiness: { periodSeconds: 10, timeoutSeconds: 5, failureThreshold: 3 } };
  const items = { ...shop, copies: 3, readiness: { periodSeconds: 5, timeoutSeconds: 1, failureThreshold: 6 } };
  assert.deepEqual([limitFor(podinfo, "freeze"), limitFor(items, "freeze"), limitFor(podinfo, "crash"), limitFor(items, "crash")], [70, 70, 10, 10]);
});

const rounds = (change: (n: number) => Partial<Round> = () => ({})): Round[] => Array.from({ length: 10 }, (_, i) => ({ extra: 100, tested: true, lostRecovery: false, secondExtra: 3, secondDiffers: false, ...change(i) }) as Round);
test("version 3: a second normal copy that differs too much gives UNPROVEN, in both directions", () => {
  const rules = rulesFor(3, "crash", { crash: 10 });
  assert.equal(judgeFailure(rounds(), rules).verdict, "NEEDED");
  for (const extra of [10, -10, 500]) {
    const j = judgeFailure(rounds((n) => (n === 4 ? { secondExtra: extra } : {})), rules);
    assert.equal(j.verdict, "UNPROVEN");
    assert.match(j.reason, /too noisy/);
  }
  assert.equal(judgeFailure(rounds((n) => (n === 4 ? { secondExtra: 9 } : {})), rules).verdict, "NEEDED");
  assert.equal(judgeFailure(rounds((n) => (n === 4 ? { secondDiffers: true } : {})), rules).verdict, "UNPROVEN");
  assert.equal(judgeFailure(rounds((n) => (n === 4 ? { extra: 0, secondExtra: 50 } : { extra: 0 })), rules).verdict, "UNPROVEN");
  assert.equal(judgeFailure(rounds(() => ({ extra: 0 })), rules).verdict, "NO EFFECT FOUND");
});
test("version 3: a missing second copy never gives a verdict, and versions 1 and 2 do not look at it", () => {
  assert.equal(judgeFailure(rounds(() => ({ secondExtra: null })), rulesFor(3, "crash", { crash: 10 })).verdict, "UNPROVEN");
  assert.equal(judgeFailure(rounds(() => ({ secondExtra: 999 })), rulesFor(2, "crash")).verdict, "NEEDED");
});

test("a full test has three copies in each round: two normal ones and one without the line", () => {
  const runs = planRuns("s", { crash: ["replicas"] }, 10, { second: true });
  assert.equal(runs.length, 30);
  for (let round = 1; round <= 10; round++) {
    const mine = runs.filter((r) => r.round === round);
    assert.deepEqual(mine.map((r) => `${r.setting}${r.second ? " second" : ""}`).sort(), ["null", "null second", "replicas"]);
    assert.equal(Math.max(...mine.map((r) => r.position)) - Math.min(...mine.map((r) => r.position)), 2);
  }
  assert.ok(new Set(runs.map((r) => (r.position - 1) % 3 === 0 && r.setting !== null)).size === 2, "the order inside a round is random");
  const plan = { batch: "b", practice: false, seed: "s", rulesVersion: 3, rulesChecksum: "", inputs: "", imageTag: "", settings: ["replicas"], tests: { crash: ["replicas"] }, limits: { crash: 10 }, rounds: 10, runs };
  const records = runs.map((r) => ({ ...r, id: `b/${r.position}`, status: "valid", noisy: [], recovered: true, metrics: { failed: r.setting ? 80 : r.second ? 4 : 2, slow: 0 }, situations: { replicas: { happened: true, evidence: "e" } } }) as unknown as RunRecord);
  assert.equal(judgePlan(plan, records)[0]!.overall.verdict, "NEEDED");
  assert.equal(judgePlan(plan, records.filter((r) => !r.second))[0]!.overall.verdict, "UNPROVEN");
});

test("charts that reach beyond their namespace are refused, with a reason", () => {
  const pod = (spec: object) => [{ kind: "Deployment", metadata: { name: "x" }, spec: { template: { spec: { containers: [{ name: "c" }], ...spec } } } }];
  const bad: [object[], RegExp][] = [
    [[{ kind: "ClusterRole", metadata: { name: "x" } }], /belongs to the whole cluster/], [[{ kind: "ClusterRoleBinding", metadata: { name: "x" } }], /whole cluster/],
    [[{ kind: "CustomResourceDefinition", metadata: { name: "x" } }], /whole cluster/], [[{ kind: "NetworkPolicy", metadata: { name: "x" } }], /block of the internet/],
    [[{ kind: "DaemonSet", metadata: { name: "x" } }], /every machine/], [[{ kind: "Strange", metadata: { name: "x" } }], /does not know/],
    [[{ kind: "ConfigMap", metadata: { name: "x", namespace: "kube-system" } }], /kube-system/],
    [[{ kind: "RoleBinding", metadata: { name: "x" }, roleRef: { kind: "ClusterRole" } }], /role of the whole cluster/],
    [pod({ hostNetwork: true }), /hostNetwork/], [pod({ hostPID: true }), /hostPID/], [pod({ volumes: [{ name: "v", hostPath: { path: "/etc" } }] }), /files of the host \(\/etc\)/],
    [pod({ containers: [{ name: "c", securityContext: { privileged: true } }] }), /privileged/], [pod({ initContainers: [{ name: "i", securityContext: { privileged: true } }] }), /privileged container \(i\)/],
    [pod({ containers: [{ name: "c", securityContext: { capabilities: { add: ["SYS_ADMIN"] } } }] }), /SYS_ADMIN/], [pod({ containers: [{ name: "c", ports: [{ hostPort: 80 }] }] }), /port on the host/],
  ];
  for (const [objects, reason] of bad) {
    const found = refusals(objects as any[], "ns");
    assert.equal(found.length, 1, String(reason));
    assert.match(found[0]!, reason);
  }
  assert.deepEqual(refusals(pod({}), "ns"), []);
});

test("only the chosen line disappears, also when it is built into the chart", async () => {
  const items = await loadProject("forgeflow-items");
  const [before, after] = [await render(items, null), await render(items, { value: null, line: "readinessProbe" })];
  const container = (objects: any[]) => objects.find((o) => o.kind === "Deployment").spec.template.spec.containers[0];
  assert.ok(container(before).readinessProbe && !container(after).readinessProbe);
  container(before).readinessProbe = undefined;
  assert.equal(JSON.stringify(before), JSON.stringify(after));
});

test("secrets do not reach the saved files", () => {
  const invented = "s3cret-value";
  const mask = maskFor([invented, "abc"]);
  assert.equal(mask(`url=db://u:${invented}@db and ${Buffer.from(invented).toString("base64")}, abc`), "url=db://u:(secret)@db and (secret), abc");
  assert.doesNotMatch(withoutSecrets("kind: Secret\napiVersion: v1\nmetadata:\n  name: x\nstringData:\n  a: hunter2\n"), /hunter2/);
});

test("answers are compared with what the file expects", () => {
  const answer = { status: 200, text: '{"id":5,"a":{"b":[1,2]}}', body: { id: 5, a: { b: [1, 2] } }, headers: new Headers({ Location: "/items/5" }) };
  for (const good of [{ status: 200 }, { status: 0 }, { status: 200, has: ["id"] }, { status: 200, json: { "a.b": [1, 2] } }, { status: 200, contains: '"id":5' }, { status: 200, header: { location: "/items/" } }]) assert.ok(isRight(answer, good), JSON.stringify(good));
  for (const wrong of [{ status: 201 }, { status: 200, has: ["name"] }, { status: 200, json: { id: 6 } }, { status: 200, contains: "no" }, { status: 200, header: { location: "/other" } }]) assert.ok(!isRight(answer, wrong), JSON.stringify(wrong));
  assert.deepEqual(withNames({ path: "/items/{marker}", list: ["{run}", "{other}"] }, { marker: "7", run: "r" }), { path: "/items/7", list: ["r", "{other}"] });
});

test("each project has tables of its own", () => {
  assert.deepEqual(["sample-shop", "podinfo", "forgeflow-items"].map(schemaOf), ["public", "app_podinfo", "app_forgeflow_items"]);
});

test("every command names ConfigJury's own cluster, never the default one", () => {
  const files = ["runner/src", "api/src", "scripts"].flatMap((f) => readdirSync(path.join(ROOT, f)).map((name) => path.join(ROOT, f, name)));
  let seen = 0;
  for (const file of files) for (const [i, line] of readFileSync(file, "utf8").split("\n").entries()) {
    if (/^\s*(\/\/|\*)/.test(line)) continue;
    // "helm pull" only downloads a file, and "kubectl config" only reads or restores the name of the default context.
    if (/(run|works|spawn|execFile|spawnSync)\("(kubectl|helm)"/.test(line) && !/\["(pull|config)"/.test(line)) {
      seen++;
      assert.match(line, /"--(kube-)?context", CONTEXT/, `${file}:${i + 1}`);
    }
  }
  assert.ok(seen >= 5, String(seen));
});

test("init suggests a file for a chart that it has never seen, and says what is still to do", () => {
  const folder = mkdtempSync(path.join(tmpdir(), "configjury-"));
  const init = (...args: string[]) => spawnSync(process.execPath, [path.join(ROOT, "runner/src/app-cli.ts"), "init", "new-app", ...args], { encoding: "utf8", env: { ...process.env, CONFIGJURY_PROJECTS: folder } });
  const source = path.join(ROOT, "projects/forgeflow-items");
  const args = ["--chart", path.join(source, "chart"), "--values", path.join(source, "values.yaml")];
  try {
    const made = init(...args);
    assert.equal(made.status, 0, made.stderr);
    const text = readFileSync(path.join(folder, "new-app/configjury.yaml"), "utf8");
    assert.match(text, /app: \{ deployment: demo-items, service: demo-items, port: 8000, ready: \/health\/ready \}/);
    assert.match(text, /- \{ name: replicas, value: replicas, failures: \[crash, gentle\] \}/);
    assert.match(text, /- \{ name: readiness-probe, line: readinessProbe, failures: \[freeze\] \}/);
    assert.match(text, /POSTGRES_PASSWORD: \{ env: NEW_APP_TEST_POSTGRES_PASSWORD \}/);
    assert.match(text, /TODO/);
    const again = init(...args);
    assert.notEqual(again.status, 0); // It never overwrites somebody's work.
    assert.match(again.stderr + again.stdout, /exists already/);
  } finally {
    rmSync(folder, { recursive: true });
  }
});
