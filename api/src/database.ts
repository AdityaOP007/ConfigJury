// The connections to the results database. Two users: one can only read the results,
// the other can only change the queue.
import { readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { schemaOf } from "../../runner/src/database.ts";
import { RESULTS_PORT } from "../../scripts/lib.mjs";
import { ROOT } from "./files.ts";

export const READER = "configjury_reader";
export const QUEUER = "configjury_queue";
export type User = typeof READER | typeof QUEUER;
const PASSWORD_NAME: Record<User, string> = { [READER]: "READER_PASSWORD", [QUEUER]: "QUEUE_PASSWORD" };
/** Ignored by Git. The tests use a database and a file of their own. */
export const ENV_FILE = process.env.API_ENV_FILE ?? path.join(ROOT, "api/.env");
export const HOST = "127.0.0.1";
export const PORT = Number(process.env.RESULTS_DB_PORT ?? RESULTS_PORT);

export class NotSetUp extends Error {}

export function readPassword(user: User, file = ENV_FILE): string | null {
  try {
    return new RegExp(`^${PASSWORD_NAME[user]}=(.+)$`, "m").exec(readFileSync(file, "utf8"))?.[1] ?? null;
  } catch {
    return null;
  }
}
export const readerPassword = () => readPassword(READER);
export const passwordLine = (user: User, password: string) => `${PASSWORD_NAME[user]}=${password}`;

export type Query = <T extends pg.QueryResultRow>(sql: string, values?: unknown[]) => Promise<T[]>;
export interface Database {
  query: Query;
  /** Several statements that count together or not at all. */
  together: <T>(work: (query: Query) => Promise<T>) => Promise<T>;
  close: () => Promise<void>;
}

/** A connection must open within this time, or the database counts as off. */
const OPENS_WITHIN_MS = 2000;
/** Waiting for one of our own connections to be free is something else: the database is on, only busy. */
const FREE_WITHIN_MS = 20_000;
class QuickClient extends pg.Client {
  // The pool hides the password from a copy, so it is named here.
  constructor(config?: string | pg.ClientConfig) {
    const options = config as pg.ClientConfig;
    super({ ...options, password: options.password, connectionTimeoutMillis: OPENS_WITHIN_MS });
  }
}

const optionsFor = (user: User, port: number): pg.ClientConfig => {
  // Looked up late, so that the API can start before the database does.
  const password = readPassword(user);
  if (!password) throw new NotSetUp();
  return { host: HOST, port, user, database: "configjury", password, connectionTimeoutMillis: OPENS_WITHIN_MS };
};

export function connect(port = PORT, user: User = READER, schema = "public"): Database {
  let pool: pg.Pool | null = null;
  const open = () => {
    if (!pool) {
      pool = new pg.Pool({ ...optionsFor(user, port), Client: QuickClient, connectionTimeoutMillis: FREE_WITHIN_MS, max: 4, options: `-c search_path=${schema}` });
      pool.on("error", () => {}); // The next query reports it.
    }
    return pool;
  };
  return {
    query: async (sql, values = []) => (await open().query(sql, values)).rows as never,
    async together(work) {
      const client = await open().connect();
      try {
        await client.query("BEGIN");
        const result = await work(async (sql, values = []) => (await client.query(sql, values)).rows as never);
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    },
    close: async () => { await pool?.end(); },
  };
}

/** Each project has tables of its own. This gives the reader's view of them. */
const readers = new Map<string, Database>();
export function resultsOf(project: string, port = PORT): Query {
  const key = `${port} ${project}`;
  if (!readers.has(key)) readers.set(key, connect(port, READER, schemaOf(project)));
  return async (sql, values) => {
    try {
      return await readers.get(key)!.query(sql, values);
    } catch (error) {
      if ((error as { code?: string }).code === "42P01") return []; // No tables yet: nothing was tested.
      throw error;
    }
  };
}
export const closeReaders = async () => { for (const r of readers.values()) await r.close(); readers.clear(); };

/** One connection of its own, for a lock that must end when its owner does. */
export async function connectOnce(user: User, port = PORT): Promise<pg.Client> {
  const client = new pg.Client(optionsFor(user, port));
  client.on("error", () => {});
  await client.connect();
  return client;
}

/** Does this error mean that the database cannot be reached? */
export function isOff(error: unknown): boolean {
  const { code, message } = error as { code?: string; message?: string };
  return ["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EPIPE", "57P01", "57P02", "57P03"].includes(code ?? "")
    || /timeout exceeded when trying to connect|timeout expired|Connection terminated|Client has encountered a connection error/.test(message ?? "");
}
