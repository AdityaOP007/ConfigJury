// Stores finished runs in a separate PostgreSQL container. The raw files stay the
// original: this database can always be filled again from them.
import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import pg from "pg";
import { parse } from "yaml";
import { CHART, ensureInDocker, run } from "../../scripts/lib.mjs";
import { RUNNER } from "./config.ts";
import type { RunRecord } from "./run.ts";

const CONTAINER = "configjury-results-db";
const VOLUME = "configjury-results-data";
const PORT = 55432;
const LABEL = "configjury.dev/managed-by=runner";
const ENV_FILE = path.join(RUNNER, ".env"); // Ignored by Git.

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS batches (id text PRIMARY KEY, started_at timestamptz NOT NULL, image_tag text NOT NULL);
  CREATE TABLE IF NOT EXISTS runs (
    id text PRIMARY KEY,
    batch_id text NOT NULL REFERENCES batches (id),
    position integer NOT NULL,
    removed_setting text,                        -- null means a normal copy
    failure text NOT NULL CHECK (failure IN ('none', 'gentle', 'crash')),
    status text NOT NULL CHECK (status IN ('valid', 'invalid', 'failed')),
    reason text,
    started_at timestamptz NOT NULL,
    finished_at timestamptz,
    requests integer, failed integer, dropped integer, slow integer,
    p50_ms double precision, p95_ms double precision, p99_ms double precision, max_ms double precision,
    failure_seconds double precision, affected_seconds double precision, ready_again_seconds double precision,
    marker_survived boolean, tables_created integer, data_loss_warnings integer,
    crash_exit_code integer, crash_restarts integer,
    details jsonb NOT NULL                       -- the complete run.json
  );
  CREATE TABLE IF NOT EXISTS setting_usage (
    run_id text NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
    setting text NOT NULL,
    used text NOT NULL CHECK (used IN ('used', 'not used', 'unknown', 'removed')),
    evidence text NOT NULL,
    PRIMARY KEY (run_id, setting)
  );
  ALTER TABLE runs ADD COLUMN IF NOT EXISTS timing_sensitive boolean NOT NULL DEFAULT false;
  ALTER TABLE runs ADD COLUMN IF NOT EXISTS is_repeat boolean NOT NULL DEFAULT false;
`;

/** Starts the results database if needed and returns a connection pool. */
export async function openDatabase(): Promise<pg.Pool> {
  const found = (await run("docker", ["ps", "-a", "--filter", `name=^/${CONTAINER}$`, "--format", "{{.State}}"])).trim();
  let env = await readFile(ENV_FILE, "utf8").catch(() => null);
  if (!found) {
    const volume = (await run("docker", ["volume", "ls", "-q", "--filter", `name=^${VOLUME}$`])).trim();
    if (volume && !env) throw new Error(`the volume ${VOLUME} exists, but its password file ${ENV_FILE} is missing`);
    if (!env) {
      env = `POSTGRES_USER=configjury\nPOSTGRES_DB=configjury\nPOSTGRES_PASSWORD=${randomBytes(24).toString("hex")}\n`;
      await writeFile(ENV_FILE, env, { mode: 0o600 });
    }
    const image = parse(await readFile(path.join(CHART, "values.yaml"), "utf8")).database.image;
    await ensureInDocker(image, "PostgreSQL", "sample-app/chart/values.yaml");
    await run("docker", ["run", "-d", "--name", CONTAINER, "--label", LABEL, "--env-file", ENV_FILE,
      "-v", `${VOLUME}:/var/lib/postgresql/data`, "-p", `127.0.0.1:${PORT}:5432`, image]);
    console.log(`Started the results database ${CONTAINER} on 127.0.0.1:${PORT}`);
  } else {
    const label = (await run("docker", ["inspect", CONTAINER, "--format", '{{index .Config.Labels "configjury.dev/managed-by"}}'])).trim();
    if (label !== "runner") throw new Error(`a container named ${CONTAINER} exists, but ConfigJury did not create it`);
    if (!env) throw new Error(`the password file ${ENV_FILE} is missing`);
    if (found !== "running") await run("docker", ["start", CONTAINER]);
  }
  const password = /^POSTGRES_PASSWORD=(.+)$/m.exec(env)?.[1];
  const pool = new pg.Pool({ host: "127.0.0.1", port: PORT, user: "configjury", database: "configjury", password, connectionTimeoutMillis: 2000 });
  pool.on("error", () => {}); // The next query reports it.
  for (const deadline = Date.now() + 30_000; ; await sleep(500)) {
    try {
      await pool.query(SCHEMA);
      return pool;
    } catch (error) {
      if (Date.now() < deadline) continue;
      await pool.end();
      throw error;
    }
  }
}

/** Saves runs. Saving one again replaces it, so an import can be repeated. */
export async function storeRuns(pool: pg.Pool, records: RunRecord[]): Promise<void> {
  for (const r of records) {
    const m = r.metrics;
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("INSERT INTO batches VALUES ($1, $2, $3) ON CONFLICT (id) DO UPDATE SET started_at = LEAST(batches.started_at, EXCLUDED.started_at)", [r.batch, r.startedAt, r.imageTag]);
      await client.query("DELETE FROM runs WHERE id = $1", [r.id]);
      const values = [
        r.id, r.batch, r.position, r.setting, r.failure, r.status, r.reasons.join("; ") || null, r.startedAt, r.finishedAt,
        m?.requests, m?.failed, m?.dropped, m?.slow, m?.p50, m?.p95, m?.p99, m?.max, m?.failureSeconds, m?.affectedSeconds,
        r.readyAgainSeconds, r.markerSurvived, r.tablesCreated, r.dataLossWarnings, r.crash?.exitCode, r.crash?.restarts,
        JSON.stringify(r), r.failure === "gentle", r.repeat ?? false,
      ];
      await client.query(`INSERT INTO runs VALUES (${values.map((_, i) => `$${i + 1}`).join(", ")})`, values);
      for (const [setting, usage] of Object.entries(r.usage ?? {})) {
        await client.query("INSERT INTO setting_usage VALUES ($1, $2, $3, $4)", [r.id, setting, usage.used, usage.evidence]);
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }
}
