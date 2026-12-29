// Starting, watching and cancelling tests in the browser. The runner is a pretend one, so its numbers mean nothing.
import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { CLUSTER } from "../../scripts/lib.mjs";
import { pretendRunners, read, set } from "../../api/test/pretend/world.ts";
import { LINE, REPEATS } from "../../api/test/sources.ts";
import { PRETEND as WORLD } from "../playwright.config.ts";
import { inWorld } from "./pretend.ts";

const { url: PRETEND, folder: FOLDER } = WORLD;
const { speed, state, startTest, cancelTest } = inWorld(WORLD);

test.describe.configure({ mode: "serial" }); // They share one queue.
test.afterEach(() => { set(FOLDER, "problem", null); set(FOLDER, "worse", null); set(FOLDER, "noisy", null); set(FOLDER, "battery", null); speed(150); });

test("the form shows the time first, and explains why two lines cannot be tested", async ({ page }) => {
  await page.goto(`${PRETEND}/#/tests`);
  await expect(page.locator('input[name="setting"]')).toHaveCount(7 - REPEATS.filter((r) => r.line === 0).length);
  await expect(page.locator('[data-cannot="memory-limit"]')).toContainText("cannot be tested here. None of our four failures");
  await expect(page.locator('[data-cannot="cpu-limit"]')).toContainText("cannot be tested here. This line matters when");
  await expect(page.getByRole("button", { name: "Start the quick look" })).toBeDisabled();
  await page.locator('input[value="control-unused"]').check();
  await expect(page.locator('input[name="failure"]')).toHaveCount(4);
  await page.locator('input[value="stall"]').check();
  await expect(page.getByText("Quick look, about 3 minutes")).toBeVisible();
  await expect(page.getByText("Full test, about 42 minutes")).toBeVisible();
  await page.locator('input[value="replicas"]').check();
  await expect(page.locator('input[name="failure"]')).toHaveCount(2);
});

test("a quick look: watch it live, refresh the page, and get a difference but no verdict", async ({ page }) => {
  speed(1500); // Longer than the second between two questions of the page, so no step is missed.
  await startTest(page, LINE.setting, "stall", "quick");
  await expect(page.locator('[data-step="load"][aria-current="step"]')).toBeVisible();
  await expect(page.getByText("It will give no verdict.")).toBeVisible();
  await page.reload();
  await expect(page.locator("[data-now]")).toBeVisible();
  await expect(page.locator("[data-done]")).toHaveText("1 of 2 runs finished", { timeout: 15_000 });
  await expect(page.locator('[data-outcome="quick"]')).toContainText(/In this one round, .*This is not a verdict\./, { timeout: 15_000 });
  await expect(page.locator(".word")).toHaveCount(0);
  await expect(page.locator('[data-table="live"] tbody tr')).toHaveCount(1);
  // The page of a single run.
  await page.locator('[data-table="live"] a').first().click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("One run");
  await expect(page.getByText("This run counts.")).toBeVisible();
});

test("a full test: no verdict while it runs, then the saved one beside the original, and both stay", async ({ page }) => {
  speed(40);
  set(FOLDER, "worse", "yes");
  await startTest(page, "control-unused", "stall", "full");
  await expect(page.locator("header [data-not-yet]")).toHaveText("Not a verdict yet.");
  await expect(page.locator("[data-so-far] [data-not-yet]")).toHaveText("Not a verdict yet");
  await expect(page.locator(".word")).toHaveCount(0);
  // The live table and the final one use the same numbers for the rounds.
  const [round, difference] = await page.locator('[data-table="live"] tbody tr', { hasText: /[+−]/ }).first().evaluate((tr) => [tr.children[0]!.textContent!, tr.children[4]!.textContent!]);
  await expect(state(page)).toHaveAttribute("data-state", "finished", { timeout: 20_000 });
  await expect(page.locator(`[data-table="rounds"] tr[data-round="${round}"] td`).nth(4)).toHaveText(difference!);
  const id = /test\/(\d+)/.exec(page.url())![1];
  await expect(page.locator('[data-outcome="verdict"] .word').first()).toHaveText("Needed");
  await expect(page.locator('[data-two-copies="0"]')).toContainText("Every round also had a second, identical copy with the line.");
  await expect(page.locator('[data-compare="differs"]')).toContainText("The original batches say something else");
  await expect(page.locator('[data-compare="differs"] .word')).toHaveText("No effect found");
  await expect(page.locator('[data-table="rounds"] tbody tr')).toHaveCount(10);
  await page.goto(`${PRETEND}/#/`);
  await expect(page.locator('[data-setting="control-unused"] .word')).toHaveText("No effect found");
  await expect(page.locator('[data-setting="control-unused"] [data-differs]')).toHaveText("A later test says something else");
  await expect(page.locator("[data-differs]")).toHaveCount(1);
  await page.goto(`${PRETEND}/#/setting/control-unused`);
  await expect(page.locator("header .word").first()).toHaveText("No effect found");
  await expect(page.locator(`[data-later] [data-test-id="${id}"]`)).toContainText("the original batches say: No effect found");
  await page.goto(`${PRETEND}/#/tests`);
  await expect(page.locator(`[data-table="history"] [data-id="${id}"] .word`)).toHaveText("Needed");
});

test("suggest a change: the whole text first, and a draft only after a yes", async ({ page }) => {
  speed(5);
  await page.goto(`${PRETEND}/#/setting/${LINE.setting}`);
  await expect(page.locator("[data-not-possible]")).toContainText("no test with today’s rules");
  await startTest(page, LINE.setting, "stall", "full");
  await expect(state(page)).toHaveAttribute("data-state", "finished", { timeout: 30_000 });
  await expect(page.locator("[data-outdated]")).toHaveCount(0);
  await page.goto(`${PRETEND}/#/setting/${LINE.setting}`);
  await page.getByRole("button", { name: "Prepare a draft pull request" }).click();
  await expect(page.locator('[data-preview] [data-sign="-"]')).toHaveText(`Removed: - ${LINE.code}`);
  await expect(page.locator("[data-body]")).toContainText("What this does not show");
  await expect(page.locator("[data-preview]")).toContainText("Nothing has been created yet.");
  const written = () => (read(FOLDER, "github-calls") ?? "").split("\n").filter((l) => l && !l.includes('"method":"GET"')).length;
  await page.getByRole("button", { name: "Do not create it" }).click();
  expect(written()).toBe(0);
  await page.getByRole("button", { name: "Prepare a draft pull request" }).click();
  await expect(page.locator("[data-preview]")).toBeVisible();
  set(FOLDER, "github", "moved");
  await page.getByRole("button", { name: "Create this draft on GitHub" }).click();
  await expect(page.getByRole("alert")).toContainText("Something changed since the preview, so nothing was created.");
  expect(written()).toBe(0);
  set(FOLDER, "github", null);
  await page.getByRole("button", { name: "Prepare a draft pull request" }).click();
  await page.getByRole("button", { name: "Create this draft on GitHub" }).click();
  await expect(page.locator("[data-made]")).toContainText("ConfigJury never merges it.");
  expect(written()).toBe(3);
  for (const name of ["replicas", "liveness-probe"]) { // Needed: there is not even an explanation.
    await page.goto(`${PRETEND}/#/setting/${name}`);
    await expect(page.locator("[data-test]").first()).toBeVisible();
    await expect(page.locator("[data-suggest]")).toHaveCount(0);
  }
  await page.goto(`${PRETEND}/#/setting/control-unused`);
  await expect(page.locator("[data-not-possible]")).toContainText("This is a control");
});

test("cancel a running test and remove a waiting one", async ({ page }) => {
  speed(400);
  await startTest(page, "replicas", "crash", "full");
  const running = page.url();
  await expect(page.locator("[data-now] ol")).toBeVisible();
  await startTest(page, "liveness-probe", "freeze", "quick");
  await expect(page.getByText("Waiting for 1 other test.")).toBeVisible();
  await page.goto(`${PRETEND}/#/tests`);
  await expect(page.locator("[data-queue] > li")).toHaveCount(2);
  await page.getByRole("button", { name: /^Remove: livenessProbe/ }).click();
  await page.getByRole("button", { name: "Yes, remove" }).click();
  await expect(page.locator("[data-queue] > li")).toHaveCount(1);
  await page.goto(running);
  await cancelTest(page);
  await expect(page.locator('[data-outcome="cancelled"]')).toContainText("nothing was left behind");
  expect(readdirSync(path.join(FOLDER, "namespaces"))).toEqual([]);
  expect(read(FOLDER, "results/.lock")).toBeNull();
  expect(pretendRunners(FOLDER)).toEqual([]);
});

test("another project: choose it, test a line, and see its own results", async ({ page }) => {
  speed(20);
  await page.goto(`${PRETEND}/#/`);
  await expect(page.locator("[data-picker]")).toHaveValue("sample-shop");
  await page.locator("[data-picker]").selectOption({ label: "ForgeFlow service (items)" });
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("ForgeFlow service (items)");
  await expect(page.locator("nav a")).toHaveText(["Results", "Tests", "How it works"]);
  await expect(page.locator('[data-line="readiness-probe"]')).toContainText("removed from the final YAML");
  await page.getByRole("link", { name: "Test a line of this project" }).click();
  await expect(page.locator('input[name="setting"]')).toHaveCount(3);
  await expect(page.locator('[data-table="history"]')).toHaveCount(0); // The shop's tests are not here.
  await page.locator('input[value="replicas"]').check();
  await page.locator('input[value="crash"]').check();
  await page.locator('input[value="full"]').check();
  await page.getByRole("button", { name: "Start the full test" }).click();
  await expect(state(page)).toHaveAttribute("data-state", "finished", { timeout: 20_000 });
  await expect(page.locator('[data-table="rounds"] [data-second]')).toHaveCount(10);
  await page.goto(`${PRETEND}/#/project/forgeflow-items`);
  await page.locator('[data-line="replicas"][data-failure="crash"] a').click();
  await expect(page.locator("article[data-result]")).toContainText("Rules version 4");
  await page.getByText("Every round as a table").click();
  await page.locator('[data-table="rounds"] a').first().click();
  await expect(page.getByText("This run counts.")).toBeVisible();
  await expect(page.locator("[data-picker]")).toHaveValue("forgeflow-items");
  await page.goto(`${PRETEND}/#/project/podinfo`); // Not checked in this pretend world.
  await expect(page.locator("[data-problem] pre")).toHaveText("pnpm run app check podinfo");
  await page.locator("[data-picker]").selectOption("sample-shop");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Do we still need this line?");
});

test("a double click starts one test", async ({ page }) => {
  await page.goto(`${PRETEND}/#/tests`);
  await expect(page.locator('[data-table="history"]')).toBeVisible();
  const before = await page.locator('[data-table="history"] tbody tr').count();
  await page.locator('input[value="control-unused"]').check();
  await page.locator('input[value="stall"]').check();
  await page.getByRole("button", { name: "Start the quick look" }).dblclick();
  await expect(state(page)).toHaveAttribute("data-state", "finished");
  await page.goto(`${PRETEND}/#/tests`);
  await expect(page.locator('[data-table="history"] tbody tr')).toHaveCount(before + 1);
});

test("lost connection: the last numbers stay, and the page catches up", async ({ page, context }) => {
  speed(500);
  await startTest(page, "control-orders-enabled", "crash", "quick");
  await expect(page.locator("[data-now] ol")).toBeVisible();
  await context.setOffline(true);
  await expect(page.locator("[data-lost]")).toContainText("Connection lost. A running test is not affected");
  await expect(page.locator("[data-now] ol")).toBeVisible();
  await context.setOffline(false);
  await expect(page.locator("[data-lost]")).toHaveCount(0);
  await expect(state(page)).toHaveAttribute("data-state", "finished");
});

test("the database goes off during a test: the page says so and catches up", async ({ page }) => {
  test.setTimeout(60_000);
  speed(1000);
  await startTest(page, "readiness-probe", "freeze", "quick");
  await expect(page.locator("[data-now] ol")).toBeVisible();
  execFileSync("docker", ["stop", "-t", "2", "configjury-test-db-55434"]);
  await expect(page.locator("[data-lost]")).toContainText("The results database does not answer.");
  execFileSync("docker", ["start", "configjury-test-db-55434"]);
  await expect(page.locator("[data-lost]")).toHaveCount(0, { timeout: 15_000 });
  await expect(state(page)).toHaveAttribute("data-state", "finished", { timeout: 30_000 });
});

test("the cluster is off: the page says how to start it, and the test begins by itself", async ({ page }) => {
  set(FOLDER, "problem", "cluster_off");
  await startTest(page, "replicas", "gentle", "quick");
  await expect(page.locator("[data-problem]")).toContainText("The test cluster is switched off.");
  await expect(page.locator("[data-problem] pre")).toHaveText(`docker start ${CLUSTER}-control-plane`);
  set(FOLDER, "problem", null);
  await expect(state(page)).toHaveAttribute("data-state", "finished", { timeout: 15_000 });
});

test("another website cannot start or cancel anything, even in the same browser", async ({ page, context }) => {
  speed(500);
  await startTest(page, "replicas", "crash", "full");
  await expect(state(page)).toHaveAttribute("data-state", "running");
  const id = /test\/(\d+)/.exec(page.url())![1];
  const evil = await context.newPage();
  await evil.goto("http://127.0.0.1:4272/"); // A page from another origin.
  const results = await evil.evaluate(async ({ to, id }) => {
    const body = JSON.stringify({ requestId: crypto.randomUUID(), kind: "quick", setting: "replicas", failure: "crash" });
    const attempts: [string, RequestInit][] = [
      ["/api/tests", { method: "POST", mode: "no-cors", body }], ["/api/tests", { method: "POST", body, headers: { "Content-Type": "application/json", "X-ConfigJury": "1" } }],
      [`/api/tests/${id}/cancel`, { method: "POST", mode: "no-cors" }], [`/api/tests/${id}/cancel`, { method: "POST", headers: { "X-ConfigJury": "1" } }], ["/api/tests", {}],
    ];
    return Promise.all(attempts.map(([where, options]) => fetch(to + where, options).then((r) => r.type, () => "refused")));
  }, { to: PRETEND, id });
  expect(results).toEqual(["opaque", "refused", "opaque", "refused", "refused"]);
  await page.waitForTimeout(500);
  await expect(state(page)).toHaveAttribute("data-state", "running");
  await page.goto(`${PRETEND}/#/tests`);
  await expect(page.locator("[data-queue] > li")).toHaveCount(1);
  await page.goto(`${PRETEND}/#/test/${id}`);
  await cancelTest(page);
});

test("everything can be started and cancelled with the keyboard alone", async ({ page }) => {
  speed(400);
  await page.goto(`${PRETEND}/#/tests`);
  await page.locator('input[name="setting"]').first().focus();
  await page.keyboard.press("Space");
  await page.keyboard.press("Tab");
  await expect(page.locator('input[name="failure"]:focus')).toHaveCount(1);
  await page.keyboard.press("Tab");
  await page.keyboard.press("ArrowDown");
  await expect(page.locator('input[value="full"]')).toBeChecked();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(state(page)).toHaveAttribute("data-state", "running");
  await page.getByRole("button", { name: /^Cancel test/ }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Yes, cancel" }).focus();
  await page.keyboard.press("Enter");
  await expect(state(page)).toHaveAttribute("data-state", "cancelled");
});

test("the page of a single run shows the numbers of the CSV file", async ({ page }) => {
  const [head, ...rows] = readFileSync(path.join(import.meta.dirname, "../../runner/evidence/20261226T105414.csv"), "utf8").trim().split("\n").map((l) => l.split(","));
  const line = Object.fromEntries(head!.map((h, i) => [h, rows.find((r) => r[head!.indexOf("position")] === "51")![i]!]));
  await page.goto(`${PRETEND}/#/run/20261226T105414/51-freeze-normal`);
  const field = (name: string) => page.locator(`[data-field="${name}"]`);
  await expect(field("Requests")).toHaveText(line.requests!);
  await expect(field("Failed")).toHaveText(line.failed!);
  await expect(field("Slower than half a second")).toHaveText(line.slow!);
  await expect(field("All copies working again")).toHaveText(`after ${Number(line.ready_again_seconds).toFixed(1)} s`);
  await expect(field("Slipped")).toContainText("gave up after 22 seconds");
  await page.goto(`${PRETEND}/#/run/20261226T105414/99-nothing`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("This page does not exist");
});

test("the demo has no way to start or cancel a test, or to suggest a change", async ({ page }) => {
  const DEMO = "http://127.0.0.1:4272/", folder = path.join(import.meta.dirname, "../dist-demo");
  let codeLinks = 0; // The plain link to the code is the only mention of GitHub that is allowed, and only once.
  for (const file of readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((f) => /\.(js|html|json)$/.test(f))) {
    const parts = readFileSync(path.join(folder, file), "utf8").split(/(?<=["'`])https:\/\/github\.com\/AdityaOP007\/ConfigJury(?=["'`])/);
    codeLinks += parts.length - 1;
    expect(parts.join(""), file).not.toMatch(/X-ConfigJury|\/cancel|requestId|Start the (quick|full)|suggestions\/|draft pull request|github\.com|"POST"|`POST`|web-\d/);
  }
  expect(codeLinks).toBe(1);
  await page.goto(DEMO);
  await expect(page.locator("nav a")).toHaveText(["Settings", "How it works", "Batches"]);
  for (const route of ["#/tests", "#/test/1", "#/run/20261226T105414/51-freeze-normal", "#/project/podinfo/tests"]) {
    await page.goto(DEMO + route);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("This page does not exist");
  }
  await page.goto(`${DEMO}#/setting/replicas`);
  await expect(page.locator("[data-later]")).toBeVisible();
  await page.goto(`${DEMO}#/setting/db-pool-size`);
  await expect(page.locator("[data-test]").first()).toBeVisible();
  await expect(page.locator("[data-suggest], button, form")).toHaveCount(0);
  await expect(page.locator('[data-table="rounds"] td a')).toHaveCount(0);
  for (const where of ["api/tests", "api/tests/1/cancel", "api/suggestions/create"]) expect((await page.request.post(DEMO + where, { data: {} })).status()).toBe(405);
});

// The last one, because its verdict would change what the tests above see.
test("a noisy round is done again: both are shown, and it is clear which one counts", async ({ page }) => {
  speed(10);
  set(FOLDER, "noisy", "4");
  await startTest(page, "db-pool-size", "stall", "full");
  await expect(page.locator('[data-outcome="verdict"]')).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('[data-two-copies="0"][data-repeats="1"]')).toContainText("The repeat counts, whatever it shows");
  await page.getByText("Every round as a table").click();
  await expect(page.locator('[data-table="rounds"] tbody tr')).toHaveCount(11);
  await expect(page.locator('tr[data-original="4"] th')).toHaveText("4, original (not used)");
  await expect(page.locator('tr[data-round="4"] th')).toHaveText("4, repeat");
  await page.locator('tr[data-original="4"] a').first().click();
  await expect(page.getByText("This run is only shown.")).toBeVisible();
});
