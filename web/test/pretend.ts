// What the two files with pretend tests share.
import { expect, type Page } from "@playwright/test";
import { set } from "../../api/test/pretend/world.ts";

export function inWorld({ url: PRETEND, folder: FOLDER }: { url: string; folder: string }) {
  const speed = (ms: number) => set(FOLDER, "speed", String(ms));
  const state = (page: Page) => page.locator("article[data-state]");

  async function startTest(page: Page, setting: string, failure: string, kind: "quick" | "full"): Promise<void> {
    await page.goto(`${PRETEND}/#/tests`);
    await page.locator(`input[name="setting"][value="${setting}"]`).check();
    await page.locator(`input[name="failure"][value="${failure}"]`).check();
    await page.locator(`input[name="kind"][value="${kind}"]`).check();
    await page.getByRole("button", { name: kind === "quick" ? "Start the quick look" : "Start the full test" }).click();
    await expect(state(page)).toBeVisible();
  }
  async function cancelTest(page: Page) {
    await page.getByRole("button", { name: /^Cancel test/ }).click();
    await page.getByRole("button", { name: "Yes, cancel" }).click();
    await expect(state(page)).toHaveAttribute("data-state", "cancelled");
  }
  return { speed, state, startTest, cancelTest };
}
