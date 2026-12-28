// Creates the two database users and the queue, once. It changes no saved result.
import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import pg from "pg";
import { connect, ENV_FILE, HOST, isOff, passwordLine, PORT, QUEUER, READER, readPassword, type User } from "./database.ts";
import { ROOT } from "./files.ts";

const QUEUE = `
  CREATE SCHEMA IF NOT EXISTS queue;
  CREATE TABLE IF NOT EXISTS queue.tests (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    request_id uuid NOT NULL UNIQUE,              -- a double click sends the same one twice
    kind text NOT NULL CHECK (kind IN ('quick', 'full')),
    setting text NOT NULL,
    failure text NOT NULL CHECK (failure IN ('gentle', 'crash', 'freeze', 'stall')),
    state text NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'running', 'finished', 'cancelled', 'interrupted', 'failed')),
    created_at timestamptz NOT NULL DEFAULT now(),
    started_at timestamptz,
    finished_at timestamptz,
    cancel_requested_at timestamptz,
    batch text UNIQUE,                            -- the name of its results
    problem text,                                 -- why it waits or ended, as a short code
    warning text,
    progress jsonb,                               -- what the runner is doing now
    crashes integer NOT NULL DEFAULT 0
  );
  -- Made while this website was being built, for example to try out cancelling.
  ALTER TABLE queue.tests ADD COLUMN IF NOT EXISTS development boolean NOT NULL DEFAULT false;
  -- Before Phase 5A, the sample shop was the only project.
  ALTER TABLE queue.tests ADD COLUMN IF NOT EXISTS project text NOT NULL DEFAULT 'sample-shop';
  -- PostgreSQL itself refuses a second running test.
  CREATE UNIQUE INDEX IF NOT EXISTS one_running_test ON queue.tests ((true)) WHERE state = 'running';
`;
const USERS: { user: User; works: string; rights: string[] }[] = [
  { user: READER, works: "SELECT 1 FROM verdicts LIMIT 1", rights: [
    `ALTER ROLE ${READER} SET default_transaction_read_only = on`,
    `GRANT SELECT ON batches, runs, setting_usage, verdicts TO ${READER}`,
  ] },
  // No DELETE: the history stays.
  { user: QUEUER, works: "SELECT development, project FROM queue.tests LIMIT 1", rights: [
    QUEUE,
    `GRANT USAGE ON SCHEMA queue TO ${QUEUER}`,
    `GRANT SELECT, INSERT, UPDATE ON queue.tests TO ${QUEUER}`,
  ] },
];

/** Enough for the website, its worker and the tests at the same time. */
const CONNECTIONS = 30;
const OFF = "The results database is off. The website will say so.";

/** Returns what happened, in words for the terminal. */
export async function ensureUsers(port = PORT, ownerFile = path.join(ROOT, "runner/.env")): Promise<string> {
  const missing = [];
  for (const wanted of USERS) {
    const database = connect(port, wanted.user);
    try {
      await database.query(wanted.works);
      const [role] = await database.query<{ rolconnlimit: number }>("SELECT rolconnlimit FROM pg_roles WHERE rolname = current_user");
      if (role!.rolconnlimit !== CONNECTIONS) missing.push(wanted);
    } catch (error) {
      if (isOff(error)) return OFF;
      missing.push(wanted);
    } finally {
      await database.close();
    }
  }
  if (missing.length === 0) return "The two database users of the website are ready.";

  const ownerPassword = /^POSTGRES_PASSWORD=(.+)$/m.exec(await readFile(ownerFile, "utf8").catch(() => ""))?.[1];
  if (!ownerPassword) return "There is no results database yet. To make one with the saved results: node scripts/saved-results.mjs load\nOr look at them without a database: pnpm run site:demo";
  const client = new pg.Client({ host: HOST, port, user: "configjury", database: "configjury", password: ownerPassword, connectionTimeoutMillis: 2000 });
  try {
    await client.connect();
  } catch (error) {
    if (isOff(error)) return OFF;
    throw error;
  }
  try {
    const passwords = new Map(USERS.map(({ user }) => [user, readPassword(user)]));
    await client.query("BEGIN");
    for (const { user, rights } of missing) {
      // A known password stays, so that a website that is running now keeps working.
      const password = passwords.get(user) ?? randomBytes(24).toString("hex");
      passwords.set(user, password);
      const exists = (await client.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [user])).rowCount;
      // A role's password cannot be a parameter, so PostgreSQL itself puts the quotes around it.
      const { rows } = await client.query("SELECT format($1, $2::text, $3::text) AS sql", [`${exists ? "ALTER" : "CREATE"} ROLE %I LOGIN PASSWORD %L`, user, password]);
      await client.query(rows[0].sql);
      await client.query(`ALTER ROLE ${user} NOSUPERUSER NOCREATEDB NOCREATEROLE CONNECTION LIMIT ${CONNECTIONS}`);
      await client.query(`ALTER ROLE ${user} SET statement_timeout = '5s'`);
      for (const sql of rights) await client.query(sql);
    }
    await client.query("COMMIT");
    const lines = [...passwords].flatMap(([user, password]) => (password ? [passwordLine(user, password)] : []));
    await writeFile(ENV_FILE, `# The website's users of the results database. Created by "pnpm run site".\n${lines.join("\n")}\n`, { mode: 0o600 });
    return `Set up the database user ${missing.map((m) => m.user).join(" and ")}. The passwords are in api/.env.`;
  } finally {
    await client.end();
  }
}
