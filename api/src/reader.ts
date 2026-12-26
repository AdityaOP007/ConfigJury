// Creates the read-only database user, once. It changes no saved result.
import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import pg from "pg";
import { ENV_FILE, HOST, PORT, READER, connect, isOff } from "./database.ts";
import { ROOT } from "./files.ts";

/** Returns what happened, in words for the terminal. */
export async function ensureReader(): Promise<string> {
  const reader = connect();
  try {
    await reader.query("SELECT 1");
    return "The read-only database user is ready.";
  } catch (error) {
    if (isOff(error)) return "The results database is off. The website will say so.";
  } finally {
    await reader.close();
  }
  const owner = await readFile(path.join(ROOT, "runner/.env"), "utf8").catch(() => "");
  const ownerPassword = /^POSTGRES_PASSWORD=(.+)$/m.exec(owner)?.[1];
  if (!ownerPassword) return "There is no results database yet (runner/.env is missing). Try: pnpm run site:demo";
  const client = new pg.Client({ host: HOST, port: PORT, user: "configjury", database: "configjury", password: ownerPassword, connectionTimeoutMillis: 2000 });
  try {
    await client.connect();
  } catch (error) {
    if (isOff(error)) return "The results database is off. The website will say so.";
    throw error;
  }
  try {
    const password = randomBytes(24).toString("hex");
    const exists = (await client.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [READER])).rowCount;
    // A role's password cannot be a parameter, so PostgreSQL itself puts the quotes around it.
    const { rows } = await client.query("SELECT format($1, $2::text, $3::text) AS sql", [`${exists ? "ALTER" : "CREATE"} ROLE %I LOGIN PASSWORD %L`, READER, password]);
    await client.query("BEGIN");
    await client.query(rows[0].sql);
    await client.query(`ALTER ROLE ${READER} NOSUPERUSER NOCREATEDB NOCREATEROLE CONNECTION LIMIT 10`);
    await client.query(`ALTER ROLE ${READER} SET default_transaction_read_only = on`);
    await client.query(`ALTER ROLE ${READER} SET statement_timeout = '5s'`);
    await client.query(`GRANT SELECT ON batches, runs, setting_usage, verdicts TO ${READER}`);
    await client.query("COMMIT");
    await writeFile(ENV_FILE, `# The read-only user of the results database. Created by "pnpm run site".\nREADER_PASSWORD=${password}\n`, { mode: 0o600 });
    return `Created the read-only database user ${READER}. Its password is in api/.env.`;
  } finally {
    await client.end();
  }
}
