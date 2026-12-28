// The saved results, as one compressed file in Git. With it, GitHub Actions and a fresh clone have the real
// results without running any experiment. Tests from the website are not in it.
//   node scripts/saved-results.mjs save    writes the file from the results database
//   node scripts/saved-results.mjs load    fills a new, empty results database from the file
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { hostname, userInfo } from "node:os";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { RESULTS_DB, ROOT, main, run } from "./lib.mjs";

export const FOLDER = path.join(ROOT, "api/test/saved");
export const FILE = path.join(FOLDER, "results.sql.gz");
const CHECKS = path.join(ROOT, "runner/checks");
const PROJECTS = ["sample-shop", "podinfo", "forgeflow-items"];
// Table -> the column with the name of the batch, and the order of the rows.
const TABLES = { batches: ["id", "id"], runs: ["batch_id", "id"], setting_usage: ["split_part(run_id, '/', 1)", "run_id, setting"], verdicts: ["batch_id", "batch_id, setting, failure"] };

const psql = (args, input) => run("docker", ["exec", "-i", "-e", "PGTZ=UTC", RESULTS_DB, "psql", "-X", "-q", "-v", "ON_ERROR_STOP=1", "-U", "configjury", ...args], { input });

/** The same results always give the same text. */
export async function readAll() {
  const { schemaOf } = await import("../runner/src/database.ts");
  const parts = ["-- Written by scripts/saved-results.mjs. Real results, never changed by hand.\nBEGIN;\n"];
  for (const schema of PROJECTS.map(schemaOf)) for (const [table, [batch, order]] of Object.entries(TABLES)) {
    const columns = (await psql(["-Atc", `SELECT string_agg(quote_ident(column_name), ', ' ORDER BY ordinal_position) FROM information_schema.columns WHERE table_schema = '${schema}' AND table_name = '${table}'`])).trim();
    const rows = await psql(["-c", `COPY (SELECT ${columns} FROM ${schema}.${table} WHERE ${batch} NOT LIKE 'web-%' ORDER BY ${order}) TO STDOUT`]);
    parts.push(`COPY ${schema}.${table} (${columns}) FROM stdin;\n${rows}\\.\n`);
  }
  return `${parts.join("")}COMMIT;\n`;
}

/** Stops instead of removing something quietly. */
export function checkText(text, known = []) {
  const found = /password=|passwd|api_?key|BEGIN [A-Z ]*PRIVATE KEY|postgres(ql)?:\/\/|\/home\/|\/Users\/|@[a-z]+\.com|gh[ops]_[A-Za-z0-9]{20}/i.exec(text)?.[0]
    ?? known.find((k) => k.length > 3 && text.includes(k));
  if (found) throw new Error("the results may contain a secret or a personal detail, so nothing was saved");
}

async function save() {
  const passwords = (await Promise.all(["runner/.env", "api/.env"].map((f) => readFile(path.join(ROOT, f), "utf8").catch(() => "")))).join("\n");
  const known = [...passwords.matchAll(/^\w*PASSWORD=(.+)$/gm)].map((m) => m[1]);
  const text = await readAll();
  const checks = await Promise.all(PROJECTS.map(async (p) => [p, await readFile(path.join(CHECKS, `${p}.json`), "utf8")]));
  for (const part of [text, ...checks.map(([, c]) => c)]) checkText(part, [...known, hostname(), userInfo().username]);
  await mkdir(path.join(FOLDER, "checks"), { recursive: true });
  await writeFile(FILE, gzipSync(text, { level: 9 }));
  for (const [p, content] of checks) await writeFile(path.join(FOLDER, "checks", `${p}.json`), content);
  console.log(`Saved ${(text.length / 1e6).toFixed(1)} MB of results. They contain no secrets.`);
}

async function load() {
  const [{ openDatabase }, { ensureUsers }] = await Promise.all([import("../runner/src/database.ts"), import("../api/src/users.ts")]);
  const tables = async () => { for (const p of PROJECTS) await (await openDatabase(p)).end(); };
  await tables();
  const [stored] = (await psql(["-Atc", "SELECT count(*) FROM public.batches"])).trim().split("\n");
  if (stored !== "0") return void console.log("The results database already has results, so nothing was changed.");
  await psql([], gunzipSync(await readFile(FILE)).toString("utf8"));
  console.log(await ensureUsers());
  await tables(); // Now the website's user exists, and gets its rights.
  // The page needs today's image from these. "elsewhere" keeps tests off until this computer passed its own check.
  await mkdir(CHECKS, { recursive: true });
  const there = await readdir(CHECKS);
  for (const name of await readdir(path.join(FOLDER, "checks"))) if (!there.includes(name)) {
    const checked = JSON.parse(await readFile(path.join(FOLDER, "checks", name), "utf8"));
    await writeFile(path.join(CHECKS, name), `${JSON.stringify({ ...checked, elsewhere: true }, null, 2)}\n`);
  }
  console.log("Loaded the saved results.");
}

if (import.meta.main) {
  await main(async () => {
    const [what] = process.argv.slice(2);
    if (what === "save") await save();
    else if (what === "load") await load();
    else throw new Error("Use: node scripts/saved-results.mjs save, or load");
  });
}
