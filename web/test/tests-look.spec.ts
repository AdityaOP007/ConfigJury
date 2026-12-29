// How the test pages look on a phone and a desktop, in light and dark mode.
import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { set } from "../../api/test/pretend/world.ts";
import { LINE } from "../../api/test/sources.ts";
import { PRETEND_2 as WORLD } from "../playwright.config.ts";
import { inWorld } from "./pretend.ts";

const { url: PRETEND, folder: FOLDER } = WORLD;
const { speed, startTest, cancelTest } = inWorld(WORLD);
test.describe.configure({ mode: "serial" }); // They share one queue.

for (const colorScheme of ["light", "dark"] as const) for (const width of [390, 1280]) {
  test(`the test pages are accessible and do not scroll sideways: ${colorScheme}, ${width}`, async ({ browser }) => {
    speed(400);
    set(FOLDER, "battery", "yes");
    const page = await (await browser.newContext({ colorScheme, viewport: { width, height: 844 } })).newPage();
    const errors: string[] = [];
    page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
    page.on("pageerror", (e) => errors.push(e.message));
    const look = async (what: string) => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth), what).toBeLessThanOrEqual(width);
      const { violations } = await new AxeBuilder({ page }).analyze();
      expect(violations.map((v) => `${what}: ${v.id} ${v.nodes[0]!.target}`)).toEqual([]);
    };
    await startTest(page, "control-unused", "freeze", "full");
    await expect(page.locator("[data-battery]")).toBeVisible();
    await expect(page.locator('[data-table="live"]')).toBeVisible();
    await look("live");
    const live = page.url();
    await page.goto(`${PRETEND}/#/tests`);
    await page.locator('input[value="replicas"]').check();
    await expect(page.locator("[data-queue] > li")).toHaveCount(1);
    await look("tests");
    await page.goto(live);
    await cancelTest(page);
    await look("cancelled");
    await page.goto(`${PRETEND}/#/run/20261226T105414/51-freeze-normal`);
    await expect(page.locator('[data-table="usage"]')).toBeVisible();
    await look("run");
    await page.goto(`${PRETEND}/#/project/forgeflow-items`);
    await expect(page.locator('[data-table="lines"]')).toBeVisible();
    await look("project");
    await page.goto(`${PRETEND}/#/project/podinfo/tests`);
    await expect(page.locator("[data-problem]")).toBeVisible();
    await look("project not checked");
    set(FOLDER, "battery", null);
    speed(5);
    await startTest(page, LINE.setting, "stall", "full");
    await expect(page.locator("article[data-state]")).toHaveAttribute("data-state", "finished", { timeout: 30_000 });
    await page.goto(`${PRETEND}/#/setting/${LINE.setting}`);
    await page.getByRole("button", { name: "Prepare a draft pull request" }).click();
    await expect(page.locator("[data-preview]")).toBeVisible();
    await look("preview of a suggestion");
    expect(errors).toEqual([]);
  });
}
