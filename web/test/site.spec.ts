import { AxeBuilder } from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { readdirSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { BATCHES, cell, csv, csvRun, reportTable, reportVerdicts, ROOT, ROUND_TABLES } from "../../api/test/sources.ts";

const LIVE = "http://127.0.0.1:4270/", OFF = "http://127.0.0.1:4271/", DEMO = "http://127.0.0.1:4272/";
const WORD: Record<string, string> = { "NEEDED": "Needed", "NO EFFECT FOUND": "No effect found", "UNPROVEN": "Unproven" };
const verdicts = reportVerdicts();
const PODINFO = readdirSync(path.join(ROOT, "web/demo/data/projects/podinfo/results")).map((f) => `#/project/podinfo/result/${f.replace(".json", "")}`);
const plain = (s: string) => s.replace("−", "-").replace("+", "");

for (const [mode, base] of [["live", LIVE], ["demo", DEMO]] as const) {
  test.describe(mode, () => {
    test("the main page marks the nine lines with a word and an icon", async ({ page }) => {
      await page.goto(base);
      await expect(page.locator("[data-setting]")).toHaveCount(9);
      for (const [name, verdict] of verdicts) {
        const line = page.locator(`[data-setting="${name}"]`);
        await expect(line.locator(".word")).toHaveText(WORD[verdict]!);
        await expect(line.locator("svg")).toBeVisible();
      }
      for (const v of Object.keys(WORD)) await expect(page.locator(`[data-count="${v}"] strong`)).toHaveText(String([...verdicts.values()].filter((x) => x === v).length));
      await expect(page.getByText("Used to test ConfigJury itself", { exact: true })).toHaveCount(2);
      await expect(page.locator(".code-line")).toHaveCount(48);
      await expect(page.locator(".demo-banner")).toHaveCount(mode === "demo" ? 1 : 0);
    });

    test("every number and verdict matches the CSV files and the reports", async ({ page }) => {
      let rows = 0;
      for (const [name, verdict] of verdicts) {
        await page.goto(`${base}#/setting/${name}`);
        await expect(page.locator("header p .word").first()).toHaveText(WORD[verdict]!);
        const tables = page.locator('[data-table="rounds"]');
        const expected = ROUND_TABLES.filter((t) => t.settings.includes(name));
        await expect(tables).toHaveCount(expected.length * 2);
        for (const { failure, batches, file, heading, settings } of expected) for (const [k, batch] of batches.entries()) {
          const report = reportTable(file, heading);
          const shown = await page.locator(`[data-table="rounds"][data-batch="${batch}"][data-failure="${failure}"] tbody tr`).evaluateAll((trs) => trs.map((tr) => [...tr.children].map((c) => c.textContent!)));
          const labels = await page.locator(`[data-test="${failure}"] [data-round][role="img"]`).evaluateAll((gs) => gs.map((g) => g.getAttribute("aria-label")!));
          expect(shown.length).toBe(10);
          shown.forEach((row, i) => {
            const normal = csvRun(batch, failure, i + 1, "normal"), changed = csvRun(batch, failure, i + 1, name);
            const difference = Number(changed.affected) - Number(normal.affected);
            const time = (l: typeof normal) => failure === "stall" ? "no copy was lost" : l.ready_again_seconds ? `${Number(l.ready_again_seconds).toFixed(1)} s` : "never";
            expect([row[0], row[1], row[2], row[3], plain(row[4]!), row[5], row[6]]).toEqual([String(i + 1), `${normal.planned_moment_ms} ms`, normal.affected, changed.affected, String(difference), time(normal), time(changed)]);
            expect(row[7]!.includes("noisy (with the line)")).toBe(normal.noisy !== "");
            expect(row[7]!.includes("noisy (without it)")).toBe(changed.noisy !== "");
            expect(row[7]!.includes("slipped")).toBe(batch === BATCHES[3] && normal.position === "51");
            const written = cell(report[i]![3 + settings.indexOf(name) * 2 + k]!);
            expect([written.affected, written.extra]).toEqual([Number(changed.affected), difference]);
            expect(plain(labels[i]!.split("; ")[k]!)).toContain(`batch ${k + 1}: ${difference} (${changed.affected} without the line, ${normal.affected} with it`);
            rows++;
          });
        }
      }
      expect(rows).toBe(240);
    });

    test("the batches page matches the CSV files and the reports", async ({ page }) => {
      await page.goto(`${base}#/batches`);
      for (const [i, id] of BATCHES.entries()) {
        const field = (name: string) => page.locator(`li[data-batch="${id}"] [data-field="${name}"]`);
        const rows = reportTable(`runner/REPORT-3${i < 2 ? "A" : "B"}.md`, "## Quality of the runs");
        await expect(field("Seed")).toHaveText(rows.find((r) => r[0]!.startsWith("Seed"))![1 + (i % 2)]!.replaceAll("`", ""));
        await expect(field("Valid runs")).toHaveText("80 of 80");
        await expect(field("Noisy runs")).toHaveText(String(csv(id).filter((l) => l.noisy).length));
        await expect(field("Rules version")).toHaveText(i < 2 ? "1" : "2");
        await expect(field("Slipped runs")).toHaveText(["does not apply", "does not apply", "0", "1"][i]!);
        await expect(field("Checksum of the rules")).toHaveText(/^[0-9a-f]{64}$/);
        await expect(field("Checksum of the whole test")).toHaveText(new RegExp(`^${csv(id)[0]!.inputs}`));
      }
      await expect(page.locator('[data-table="rest"] tbody tr')).toHaveCount(15);
    });
  });
}

test("Needed by recovery: liveness", async ({ page }) => {
  await page.goto(LIVE);
  await page.locator('[data-setting="liveness-probe"]').click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("livenessProbe");
  await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
  await expect(page.locator('[data-recovery] [data-side="normal"]')).toHaveText("all 20 rounds, after 53.5 to 62.6 s");
  await expect(page.locator('[data-recovery] [data-side="changed"]')).toHaveText("never, in 20 of 20 rounds");
  await expect(page.locator("[data-remarks]")).toContainText("Round 4 of batch 2 slipped.");
  await expect(page.getByRole("heading", { name: "What this does not show" })).toBeVisible();
});

test("two failures, two answers: replicas", async ({ page }) => {
  await page.goto(`${LIVE}#/setting/replicas`);
  await expect(page.locator('[data-test="gentle"] .word').first()).toHaveText("Unproven");
  await expect(page.locator('[data-test="crash"] .word').first()).toHaveText("Needed");
  await expect(page.getByText("one kind of failure with Needed is enough. So the line is Needed overall")).toBeVisible();
  await expect(page.locator('[data-table="overall"] [data-overall] .word')).toHaveText(["Needed", "Needed"]);
});

test("No effect found: the pool size explains the default", async ({ page }) => {
  await page.goto(`${LIVE}#/setting/db-pool-size`);
  await expect(page.getByText("This is about the line, not the feature.")).toBeVisible();
  await expect(page.locator('[data-test="stall"]')).toContainText("Yes, in 10 of 10 rounds of batch 1 and 10 of 10 rounds of batch 2.");
});

test("two phases for one line: the unused control", async ({ page }) => {
  await page.goto(`${LIVE}#/setting/control-unused`);
  await expect(page.getByText("This line was tested in two phases")).toBeVisible();
  await expect(page.locator('[data-table="overall"] tbody')).toHaveCount(4);
  await expect(page.locator("[data-test]")).toHaveCount(4);
});

test("Unproven: the memory limit says why", async ({ page }) => {
  await page.goto(`${LIVE}#/setting/memory-limit`);
  await expect(page.getByRole("heading", { name: "Why it is unproven" })).toBeVisible();
  await expect(page.getByText("46 MB of 256")).toBeVisible();
  await expect(page.locator("[data-test]")).toHaveCount(0);
});

test("the marks in the chart sit where the numbers say", async ({ page }) => {
  await page.goto(`${LIVE}#/setting/readiness-probe`);
  const chart = page.locator('svg[aria-label="Chart of every round"]');
  await expect(chart.locator("circle")).toHaveCount(10);
  const cy = await chart.locator("circle").evaluateAll((cs) => cs.map((c) => Number(c.getAttribute("cy"))));
  const extra = Array.from({ length: 10 }, (_, i) => Number(csvRun(BATCHES[2]!, "freeze", i + 1, "readiness-probe").affected) - Number(csvRun(BATCHES[2]!, "freeze", i + 1, "normal").affected));
  const line = (label: string) => chart.locator("g", { has: page.locator(`text=/^${label}$/`) }).first().locator("line").getAttribute("y1").then(Number);
  const [zero, hundred] = [await line("0"), await line("\\+100")];
  extra.forEach((e, i) => expect(cy[i]!).toBeCloseTo(zero + (e / 100) * (hundred - zero), 3));
  expect(Number(await chart.locator('line[stroke-dasharray]').getAttribute("y1"))).toBeCloseTo(zero + 0.4 * (hundred - zero), 3);
});

test("the database is off", async ({ page }) => {
  await page.goto(OFF);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("The database is off");
  await expect(page.getByText("docker start configjury-results-db")).toBeVisible();
  await expect(page.locator("[data-setting]")).toHaveCount(0);
  await page.goto(`${OFF}#/how`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("How it works");
});

test("loading, empty, error, unreachable and unknown pages", async ({ page }) => {
  let answer: () => Promise<{ status: number; json: unknown } | null> = async () => null;
  await page.route("**/api/settings", async (route) => { const a = await answer(); await (a ? route.fulfill(a) : route.abort()); });
  let release = () => {};
  answer = () => new Promise((r) => { release = () => r({ status: 200, json: { file: { path: "x", lines: [], sameAsTested: true }, settings: [], testedFrom: "", testedTo: "" } }); });
  await page.goto(LIVE);
  await expect(page.getByRole("status")).toHaveText("Reading the results…");
  release();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("There are no verdicts yet");
  answer = async () => ({ status: 500, json: { error: "internal", message: "x" } });
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("The results could not be read");
  answer = async () => null;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("server does not answer");
  for (const wrong of ["#/setting/nothing-here", "#/nothing"]) {
    await page.goto(LIVE + wrong);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("This page does not exist");
  }
});

test("everything works with the keyboard alone", async ({ page }) => {
  await page.goto(LIVE);
  await expect(page.locator("[data-setting]")).toHaveCount(9);
  await page.keyboard.press("Tab");
  await expect(page.getByText("Skip to the content")).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await expect(page.locator('[data-setting="memory-limit"]')).toBeFocused();
  for (let i = 0; i < 4; i++) await page.keyboard.press("Tab");
  await expect(page.locator('[data-setting="replicas"]')).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("replicas");
  await page.locator('[data-round="1"][role="img"]').first().focus();
  await expect(page.getByText("Round 1. batch 1: +20 (20 without the line, 0 with it)")).toBeVisible();
  await page.locator("summary").first().focus();
  await page.keyboard.press("Enter");
  await expect(page.locator('[data-table="rounds"]').first()).toBeVisible();
});

async function accessible(page: Page, what: string) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.map((v) => `${what}: ${v.id} ${v.nodes[0]!.target}`)).toEqual([]);
}
for (const colorScheme of ["light", "dark"] as const) for (const width of [390, 1280]) {
  test(`accessible and without sideways scrolling: ${colorScheme}, ${width}`, async ({ browser }) => {
    const page = await (await browser.newContext({ colorScheme, viewport: { width, height: 844 } })).newPage();
    const errors: string[] = [];
    page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
    page.on("pageerror", (e) => errors.push(e.message));
    for (const [base, route] of [[LIVE, ""], [LIVE, "#/setting/liveness-probe"], [LIVE, "#/setting/replicas"], [LIVE, "#/setting/control-unused"], [LIVE, "#/setting/cpu-limit"], [LIVE, "#/how"], [LIVE, "#/batches"], [DEMO, ""]] as const) {
      await page.goto(base + route);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await page.evaluate(() => document.querySelectorAll("details").forEach((d) => { d.open = true; }));
      expect(await page.evaluate(() => document.documentElement.scrollWidth), route).toBeLessThanOrEqual(width);
      await accessible(page, `${route || "main"}`);
    }
    expect(errors).toEqual([]);
    await page.goto(OFF); // Here the browser itself reports the 503.
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await accessible(page, "off");
  });
}

test("the demo never asks for the API or another website", async ({ page }) => {
  const asked: string[] = [];
  page.on("request", (r) => asked.push(r.url()));
  for (const route of ["", "#/setting/replicas", "#/batches", "#/how"]) { await page.goto(DEMO + route); await expect(page.getByRole("heading", { level: 1 })).toBeVisible(); }
  await expect(page.locator(".demo-banner")).toHaveText(/^Saved results from 25 December 2026 to \d+ December 2026\. This is a copy\. Nothing here is live\.$/);
  expect(asked.filter((u) => !u.startsWith(DEMO) || u.includes("/api/"))).toEqual([]);
});

test("the demo has one link to another website, the code on GitHub, and no control besides the project picker", async ({ page }) => {
  for (const route of ["", "#/setting/replicas", "#/setting/db-pool-size", "#/batches", "#/how", "#/project/podinfo", PODINFO[0]!]) {
    await page.goto(DEMO + route);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    const outside = page.locator('a:not([href^="#"])');
    await expect(outside, route).toHaveCount(1);
    await expect(outside).toHaveText("View the code on GitHub (opens in a new tab)");
    await expect(outside).toHaveAttribute("href", "https://github.com/AdityaOP007/ConfigJury");
    await expect(outside).toHaveAttribute("target", "_blank");
    await expect(outside).toHaveAttribute("rel", "noopener noreferrer");
    await expect(page.locator("button, input, textarea, form, [role=button], select:not([data-picker])"), route).toHaveCount(0);
    await expect(page.locator('a[href$="/tests"], a[href*="/run/"]'), route).toHaveCount(0);
  }
  await page.goto(LIVE);
  await expect(page.locator("[data-setting]")).toHaveCount(9);
  await expect(page.locator('a:not([href^="#"])')).toHaveCount(0);
});

test("a shared link to the demo has a title, a description and a picture", async ({ page, request }) => {
  await page.goto(DEMO);
  await expect(page).toHaveTitle("ConfigJury: do we still need this line?");
  const meta = (name: string) => page.locator(`meta[property="${name}"], meta[name="${name}"]`).getAttribute("content");
  expect(await meta("og:title")).toBe("ConfigJury: do we still need this line?");
  expect(await meta("description")).toMatch(/^ConfigJury [^.]+\.$/); // One sentence.
  expect(await meta("og:description")).toBe(await meta("description"));
  const picture = await request.get(new URL((await meta("og:image"))!, DEMO).href);
  expect(picture.headers()["content-type"]).toBe("image/png");
  const png = await picture.body(); // Width and height stand at a fixed place in every PNG file.
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 627]);
  expect([await meta("og:image:width"), await meta("og:image:height")]).toEqual(["1200", "627"]);
});

test("the website is not reachable from other computers", async () => {
  const outside = Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === "IPv4" && !i.internal).map((i) => i!.address);
  expect(outside.length).toBeGreaterThan(0);
  for (const host of outside) for (const port of [4270, 4272]) {
    const open = await new Promise((r) => { const s = net.connect({ host, port, timeout: 1000 }, () => { s.destroy(); r(true); }); s.on("error", () => r(false)); s.on("timeout", () => { s.destroy(); r(false); }); });
    expect(open, `${host}:${port}`).toBe(false);
  }
});

test("no page says useless or safe to delete", async ({ page }) => {
  for (const route of ["", "#/how", ...[...verdicts.keys()].map((n) => `#/setting/${n}`)]) {
    await page.goto(LIVE + route);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    expect(await page.locator("body").innerText()).not.toMatch(/useless|safe to (delete|remove)/i);
  }
});

test("the name of the limit covers no mark, on a phone and on a desktop", async ({ page }) => {
  let charts = 0;
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    for (const where of ["#/setting/readiness-probe", "#/setting/control-unused", "#/setting/replicas", ...PODINFO]) {
      await page.goto(DEMO + where);
      await expect(page.locator("[data-limit]").first()).toBeVisible();
      charts += await page.locator('svg[aria-label="Chart of every round"]').evaluateAll((all) => all.map((svg) => {
        const a = svg.querySelector("[data-limit]")!.getBoundingClientRect(), box = svg.getBoundingClientRect();
        if (a.right > box.right) throw new Error("the label is cut off");
        for (const mark of svg.querySelectorAll("circle, path")) {
          const b = mark.getBoundingClientRect();
          if (a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom) throw new Error("a mark lies under the label");
        }
        return svg;
      }).length);
    }
  }
  expect(charts).toBeGreaterThan(10);
});

test("old verdicts are marked, and say what changed", async ({ page }) => {
  await page.goto(LIVE);
  const pool = page.locator('[data-setting="liveness-probe"]');
  await expect(pool.locator("[data-outdated]")).toContainText("Out of date");
  await expect(page.locator('[data-setting="memory-limit"] [data-outdated]')).toHaveCount(0); // It was never tested.
  await pool.click();
  await expect(page.locator("header [data-outdated]")).toContainText("the rules (version 2, now 4)");
  await expect(page.locator("header .word").first()).toHaveText("Needed"); // Still there.
});

test("a verdict by earlier rules is said calmly, and apart from an old app", async ({ page }) => {
  await page.goto(`${DEMO}#/project/podinfo`);
  const mark = page.locator('[data-line="readiness-probe"] [data-earlier-rules]');
  await expect(mark).toHaveText("Judged by earlier rules (version 3)");
  await expect(page.locator("[data-outdated]")).toHaveCount(0);
  await page.locator('[data-line="readiness-probe"][data-failure="freeze"] a').click();
  await expect(page.locator("[data-earlier-rules]")).toContainText("The app and the tested settings are still the same.");
  await expect(page.locator(".word").first()).toHaveText("Needed"); // Still there.
  await page.goto(`${DEMO}#/setting/replicas`);
  const crashes = page.locator("[data-later] li", { hasText: "Crash" });
  await expect(crashes.nth(0).locator("[data-earlier-rules]")).toHaveCount(1);
  await expect(crashes.nth(1).locator("[data-earlier-rules], [data-outdated]")).toHaveCount(0); // By the rules of today.
  await expect(page.locator("header [data-outdated]")).toContainText("Changed since this test"); // The app changed too.
});

test("the demo has the other projects and the later tests, with the Unproven one", async ({ page }) => {
  await page.goto(DEMO);
  await page.locator("[data-picker]").selectOption({ label: "podinfo" });
  await expect(page.locator('[data-line="readiness-probe"] .word')).toHaveText("Needed");
  await page.locator('[data-line="replicas"][data-failure="crash"] a').click();
  await expect(page.locator("[data-two-copies]")).toBeVisible();
  await page.goto(`${DEMO}#/setting/replicas`);
  const crashes = page.locator("[data-later] li", { hasText: "Crash" }); // The older one by rules version 3, the newer one by version 4.
  await expect(crashes.locator(".word")).toHaveText(["Unproven", "Unproven"]);
  await crashes.nth(0).locator("a").click();
  await expect(page.locator("[data-two-copies]")).toContainText("too noisy for a verdict");
  await page.goto(`${DEMO}#/setting/replicas`);
  await crashes.nth(1).locator("a").click();
  await expect(page.locator("[data-two-copies]")).toContainText("the laptop was too busy: 5 of 10 rounds had to be repeated");
});
