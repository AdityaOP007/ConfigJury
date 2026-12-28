// Saves the API's own answers as files, for the demo that needs no database.
// The same results always give the same files, byte for byte.
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { createApp } from "./app.ts";
import { closeReaders, connect, readerPassword } from "./database.ts";
import { ROOT } from "./files.ts";
import type { ProjectAnswer, ProjectSummary, SettingsAnswer } from "./types.ts";

export const DEMO = path.join(ROOT, "web/demo/data");
const SUSPICIOUS = /password|passwd|secret_|api_?key|token|BEGIN [A-Z ]*PRIVATE KEY|postgres(ql)?:\/\/|\/home\/|configjury-run-/i;

async function passwords(): Promise<string[]> {
  const owner = await readFile(path.join(ROOT, "runner/.env"), "utf8").catch(() => "");
  return [readerPassword(), /^POSTGRES_PASSWORD=(.+)$/m.exec(owner)?.[1]].filter((p) => p != null);
}

/** Stops the export instead of removing something quietly. */
export function checkForSecrets(name: string, text: string, known: string[]): void {
  // The settings file itself is shown. It names a Secret object, but holds no secret value.
  const rest = text.replaceAll('"  # A Secret with the key \\"password\\". It must exist before installing."', "")
    .replaceAll('"  # The deploy script creates it, so the password never enters Helm or Git."', "")
    .replaceAll('"  passwordSecret: sample-app-db"', "");
  if (known.some((p) => text.includes(p)) || SUSPICIOUS.test(rest)) throw new Error(`${name} may contain a secret, so nothing was exported`);
}

export async function exportDemo(target = DEMO): Promise<string[]> {
  const database = connect();
  const server = createApp(database.query, { saved: true }).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/`;
    const get = async (name: string) => {
      const response = await fetch(base + name);
      const body = await response.json();
      if (!response.ok) throw new Error(body.message);
      return body;
    };
    const settings: SettingsAnswer = await get("settings");
    const { projects }: { projects: ProjectSummary[] } = await get("projects");
    const tests = (await Promise.all(projects.map(async (p) => ((await get(`projects/${p.name}`)) as ProjectAnswer).tests.map((t) => ({ ...t, project: p.name }))))).flat();
    const results = tests.map((t) => `projects/${t.project}/results/${t.batch}`);
    settings.savedTo = [settings.testedTo, ...tests.map((t) => t.startedAt)].sort().at(-1)!;
    const names = ["settings", "batches", "projects", ...settings.settings.map((s) => `settings/${s.name}`), ...projects.map((p) => `projects/${p.name}`), ...results];
    const known = await passwords();
    const files = await Promise.all(names.map(async (name) => {
      const text = JSON.stringify(name === "settings" ? settings : await get(name), null, 1) + "\n";
      checkForSecrets(name, text, known);
      return { name: `${name}.json`, text };
    }));
    // Written beside the old files first, so a failed export leaves the old ones alone.
    const fresh = `${target}.new`;
    await rm(fresh, { recursive: true, force: true });
    for (const { name, text } of files) {
      await mkdir(path.dirname(path.join(fresh, name)), { recursive: true });
      await writeFile(path.join(fresh, name), text);
    }
    await rm(target, { recursive: true, force: true });
    await rename(fresh, target);
    return (await readdir(target, { recursive: true })).filter((f) => f.endsWith(".json")).sort();
  } finally {
    server.close();
    await database.close();
    await closeReaders();
  }
}

if (import.meta.main) {
  const files = await exportDemo().catch((error) => {
    console.error(`Export failed: ${error.message}`);
    process.exit(1);
  });
  console.log(`Saved ${files.length} files in web/demo/data. They contain no secrets.`);
}
