import { defineConfig } from "@playwright/test";
import path from "node:path";

// Uses the installed Google Chrome, so no browser is downloaded.
const server = (port: number, extra: Record<string, string> = {}, demo = "") => ({
  command: `node ../scripts/site.mjs --no-build ${demo}`, url: `http://127.0.0.1:${port}/`,
  env: { SITE_PORT: String(port), ...extra }, reuseExistingServer: false,
});
// Two pretend worlds, so that two test files can run at the same time.
export const PRETEND = { url: "http://127.0.0.1:4273", folder: path.join(import.meta.dirname, "../node_modules/.cache/world-55434"), port: 55434 };
export const PRETEND_2 = { url: "http://127.0.0.1:4274", folder: path.join(import.meta.dirname, "../node_modules/.cache/world-55437"), port: 55437 };
const pretend = (w: typeof PRETEND) => ({
  command: "node ../api/test/pretend/site.ts", url: `${w.url}/`, env: { SITE_PORT: w.url.slice(-4), WORLD_PORT: String(w.port), PRETEND_FOLDER: w.folder },
  reuseExistingServer: false, gracefulShutdown: { signal: "SIGTERM" as const, timeout: 10_000 },
});
export default defineConfig({
  testDir: "test",
  fullyParallel: true,
  workers: 4,
  reporter: "line",
  outputDir: "../node_modules/.cache/playwright",
  use: { channel: "chrome", locale: "en-GB" },
  webServer: [
    server(4270, {}, "--no-worker"), server(4271, { RESULTS_DB_PORT: "1" }, "--no-worker"), server(4272, {}, "--demo"),
    // The real API and worker, but a pretend runner and a throwaway database. Only here do the tests start tests.
    pretend(PRETEND), pretend(PRETEND_2),
  ],
});
