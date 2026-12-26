// The connection to the results database, as a user that can only read.
import { readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { ROOT } from "./files.ts";

export const READER = "configjury_reader";
export const ENV_FILE = path.join(ROOT, "api/.env"); // Ignored by Git.
export const HOST = "127.0.0.1";
export const PORT = 55432;

export class NotSetUp extends Error {}

export function readerPassword(): string | null {
  try {
    return /^READER_PASSWORD=(.+)$/m.exec(readFileSync(ENV_FILE, "utf8"))?.[1] ?? null;
  } catch {
    return null;
  }
}

export type Query = <T extends pg.QueryResultRow>(sql: string, values?: unknown[]) => Promise<T[]>;

export function connect(port = PORT): { query: Query; close: () => Promise<void> } {
  let pool: pg.Pool | null = null;
  return {
    async query(sql, values = []) {
      // Looked up late, so that the API can start before the database does.
      const password = readerPassword();
      if (!password) throw new NotSetUp();
      if (!pool) {
        pool = new pg.Pool({ host: HOST, port, user: READER, database: "configjury", password, max: 4, connectionTimeoutMillis: 2000 });
        pool.on("error", () => {}); // The next query reports it.
      }
      return (await pool.query(sql, values)).rows as never;
    },
    close: async () => { await pool?.end(); },
  };
}

/** Does this error mean that the database cannot be reached? */
export function isOff(error: unknown): boolean {
  const { code, message } = error as { code?: string; message?: string };
  return ["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EPIPE", "57P01", "57P02", "57P03"].includes(code ?? "")
    || /timeout exceeded when trying to connect|Connection terminated/.test(message ?? "");
}
