// Stores finished runs in a separate PostgreSQL container. The raw files stay the
// original: this database can always be filled again from them.
import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import pg from "pg";
import { parse } from "yaml";
import { CHART, ensureInDocker, RESULTS_DB, RESULTS_PORT, RESULTS_VOLUME, run } from "../../scripts/lib.mjs";
import { RUNNER } from "./config.ts";
import type { Plan } from "./plan.ts";
import { SHOP } from "./project.ts";
import type { SettingResult } from "./rounds.ts";
import type { RunRecord } from "./run.ts";

const [CONTAINER, VOLUME, PORT] = [RESULTS_DB, RESULTS_VOLUME, RESULTS_PORT];
const LABEL = "configjury.dev/managed-by=runner";
const ENV_FILE = path.join(RUNNER, ".env"); // Ignored by Git.

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS batches (id text PRIMARY KEY, started_at timestamptz NOT NULL, image_tag text NOT NULL);
  CREATE TABLE IF NOT EXISTS runs (
    id text PRIMARY KEY,
    batch_id text NOT NULL REFERENCES batches (id),
    position integer NOT NULL,
    removed_setting text,                        -- null means a normal copy
    failure text NOT NULL CHECK (failure IN ('none', 'gentle', 'crash', 'freeze', 'stall')),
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
  -- Phase 3A
  ALTER TABLE batches ADD COLUMN IF NOT EXISTS plan jsonb;       -- the complete plan.json, with the seed
  ALTER TABLE runs ADD COLUMN IF NOT EXISTS round integer;
  ALTER TABLE runs ADD COLUMN IF NOT EXISTS planned_moment_ms integer;
  ALTER TABLE runs ADD COLUMN IF NOT EXISTS actual_moment_ms integer;
  ALTER TABLE runs ADD COLUMN IF NOT EXISTS interrupted boolean NOT NULL DEFAULT false;
  ALTER TABLE runs ADD COLUMN IF NOT EXISTS noisy text;          -- null means the laptop was quiet
  CREATE TABLE IF NOT EXISTS verdicts (
    batch_id text NOT NULL REFERENCES batches (id) ON DELETE CASCADE,
    setting text NOT NULL,
    failure text NOT NULL CHECK (failure IN ('gentle', 'crash', 'freeze', 'stall', 'overall')),
    verdict text NOT NULL CHECK (verdict IN ('NEEDED', 'NO EFFECT FOUND', 'UNPROVEN')),
    reason text NOT NULL,
    evidence jsonb NOT NULL,                      -- every round behind the verdict
    rules_version integer NOT NULL,
    rules_checksum text NOT NULL,
    decided_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (batch_id, setting, failure)
  );
  -- Phase 3B: two more failures, and recovery
  ALTER TABLE runs DROP CONSTRAINT IF EXISTS runs_failure_check;
  ALTER TABLE runs ADD CONSTRAINT runs_failure_check CHECK (failure IN ('none', 'gentle', 'crash', 'freeze', 'stall'));
  ALTER TABLE verdicts DROP CONSTRAINT IF EXISTS verdicts_failure_check;
  ALTER TABLE verdicts ADD CONSTRAINT verdicts_failure_check CHECK (failure IN ('gentle', 'crash', 'freeze', 'stall', 'overall'));
  ALTER TABLE runs ADD COLUMN IF NOT EXISTS recovered boolean;   -- were all copies ready at the end of the load?
`;

/** Every project has tables of its own, so results can never mix. The sample shop keeps the first ones. */
export const schemaOf = (project: string) => (project === SHOP ? "public" : `app_${project.replaceAll("-", "_")}`);

/** The website's user may read a new project's results, but change nothing. */
const readerRights = (schema: string) => `DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'configjury_reader') THEN
    GRANT USAGE ON SCHEMA ${schema} TO configjury_reader;
    GRANT SELECT ON ${schema}.batches, ${schema}.runs, ${schema}.setting_usage, ${schema}.verdicts TO configjury_reader;
  END IF; END $$`;

/** Creates what is missing. Existing tables and results stay as they are. */
export async function prepareTables(pool: pg.Pool, project: string): Promise<void> {
  const schema = schemaOf(project);
  if (project !== SHOP) await pool.query(`CREATE SCHEMA IF NOT EXISTS ${schema}`);
  await pool.query(SCHEMA);
  if (project !== SHOP) await pool.query(readerRights(schema));
}

/** Starts the results database if needed and returns a connection pool for one project. */
export async function openDatabase(project: string): Promise<pg.Pool> {
  const schema = schemaOf(project);
  if (!/^[a-z0-9_]+$/.test(schema)) throw new Error(`"${project}" is not a project name`);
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
  const pool = new pg.Pool({ host: "127.0.0.1", port: PORT, user: "configjury", database: "configjury", password, connectionTimeoutMillis: 2000, options: `-c search_path=${schema}` });
  pool.on("error", () => {}); // The next query reports it.
  for (const deadline = Date.now() + 30_000; ; await sleep(500)) {
    try {
      await prepareTables(pool, project);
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
      await client.query("INSERT INTO batches (id, started_at, image_tag) VALUES ($1, $2, $3) ON CONFLICT (id) DO UPDATE SET started_at = LEAST(batches.started_at, EXCLUDED.started_at)", [r.batch, r.startedAt, r.imageTag]);
      await client.query("DELETE FROM runs WHERE id = $1", [r.id]);
      const values = [
        r.id, r.batch, r.position, r.setting, r.failure, r.status, r.reasons.join("; ") || null, r.startedAt, r.finishedAt,
        m?.requests, m?.failed, m?.dropped, m?.slow, m?.p50, m?.p95, m?.p99, m?.max, m?.failureSeconds, m?.affectedSeconds,
        r.readyAgainSeconds, r.markerSurvived, r.tablesCreated, r.dataLossWarnings, r.crash?.exitCode, r.crash?.restarts,
        JSON.stringify(r), r.failure === "gentle", r.repeat ?? false,
        r.round ?? null, r.plannedMomentMs ?? null, r.actualMomentMs ?? null, r.interrupted ?? false, r.noisy?.join("; ") || null, r.recovered ?? null,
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

export async function storePlan(pool: pg.Pool, plan: Plan): Promise<void> {
  await pool.query(
    `INSERT INTO batches (id, started_at, image_tag, plan) VALUES ($1, now(), $2, $3)
     ON CONFLICT (id) DO UPDATE SET plan = EXCLUDED.plan`,
    [plan.batch, plan.imageTag, JSON.stringify(plan)],
  );
}

/** Saves the verdicts of a batch with every round behind them. */
export async function storeVerdicts(pool: pg.Pool, plan: Plan, results: SettingResult[]): Promise<void> {
  for (const { setting, failures, overall } of results) {
    const perFailure = Object.entries(failures);
    const rows = [
      ...perFailure.map(([failure, { pairs, judgement }]) => ({ failure, ...judgement, evidence: { ...judgement, pairs } })),
      { failure: "overall", ...overall, evidence: Object.fromEntries(perFailure.map(([f, { judgement }]) => [f, judgement])) },
    ];
    for (const row of rows) {
      await pool.query(
        `INSERT INTO verdicts (batch_id, setting, failure, verdict, reason, evidence, rules_version, rules_checksum)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (batch_id, setting, failure) DO UPDATE SET verdict = EXCLUDED.verdict, reason = EXCLUDED.reason,
           evidence = EXCLUDED.evidence, rules_version = EXCLUDED.rules_version, rules_checksum = EXCLUDED.rules_checksum, decided_at = now()`,
        [plan.batch, setting, row.failure, row.verdict, row.reason, JSON.stringify(row.evidence), plan.rulesVersion, plan.rulesChecksum],
      );
    }
  }
}
