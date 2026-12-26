import { defineConfig } from "@playwright/test";

// Uses the installed Google Chrome, so no browser is downloaded.
const server = (port: number, extra: Record<string, string> = {}, demo = "") => ({
  command: `node ../scripts/site.mjs --no-build ${demo}`, url: `http://127.0.0.1:${port}/`,
  env: { SITE_PORT: String(port), ...extra }, reuseExistingServer: false,
});
export default defineConfig({
  testDir: "test",
  fullyParallel: true,
  workers: 4,
  reporter: "line",
  outputDir: "../node_modules/.cache/playwright",
  use: { channel: "chrome", locale: "en-GB" },
  webServer: [server(4270), server(4271, { RESULTS_DB_PORT: "1" }), server(4272, {}, "--demo")],
});
