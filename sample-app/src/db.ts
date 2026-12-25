import pg from "pg";
import type { Config } from "./config.js";

export class RequestTimeoutError extends Error {}
export class DatabaseUnavailableError extends Error {}

const SCHEMA_TIMEOUT_MS = 30_000;
const PING_TIMEOUT_MS = 1_500;
// Any fixed number works, as long as every copy of the app uses the same one.
const SCHEMA_LOCK_ID = 727_001;

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS products (
    id integer PRIMARY KEY,
    name text NOT NULL,
    price_cents integer NOT NULL CHECK (price_cents >= 0)
  );
  CREATE TABLE IF NOT EXISTS orders (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    customer_name text NOT NULL,
    product_id integer NOT NULL REFERENCES products (id),
    quantity integer NOT NULL CHECK (quantity > 0),
    created_at timestamptz NOT NULL DEFAULT now()
  );
  INSERT INTO products (id, name, price_cents) VALUES
    (1, 'Notebook', 450),
    (2, 'Coffee mug', 1200),
    (3, 'Desk lamp', 3500),
    (4, 'Backpack', 5900)
  ON CONFLICT (id) DO NOTHING;
`;

function errorCode(error: unknown): string | undefined {
  return (error as { code?: string } | null)?.code;
}

export class Database {
  // Serves user requests. DB_POOL_SIZE limits its connections.
  private readonly requests: pg.Pool;
  // One extra connection for table setup and readiness, so a busy request pool
  // is not mistaken for an unreachable database.
  private readonly system: pg.Pool;
  private readonly requestTimeoutMs: number;
  // True once this copy has seen the tables. If they are missing after that, data was lost.
  private tablesSeen = false;

  constructor(config: Config) {
    this.requestTimeoutMs = config.requestTimeoutMs;
    this.requests = new pg.Pool({
      ...config.db,
      max: config.dbPoolSize,
      connectionTimeoutMillis: config.requestTimeoutMs,
      application_name: "sample-app",
    });
    this.system = new pg.Pool({
      ...config.db,
      max: 1,
      connectionTimeoutMillis: PING_TIMEOUT_MS,
      application_name: "sample-app-system",
    });
    // Without a listener, losing an idle connection would crash the process.
    for (const pool of [this.requests, this.system]) {
      pool.on("error", (error) => console.error("Idle database connection lost:", error.message));
    }
  }

  /** Creates and seeds the tables. Safe to call many times and from many copies at once. */
  async ensureSchema(): Promise<void> {
    const client = await this.system.connect();
    let failure: Error | undefined;
    let created = false;
    try {
      await client.query("BEGIN");
      await client.query(`SET LOCAL statement_timeout = ${SCHEMA_TIMEOUT_MS}`);
      // Other copies wait here. PostgreSQL frees the lock when the transaction ends.
      await client.query("SELECT pg_advisory_xact_lock($1)", [SCHEMA_LOCK_ID]);
      const existing = await client.query("SELECT to_regclass('orders') IS NOT NULL AS found");
      created = !existing.rows[0].found;
      await client.query(SCHEMA_SQL);
      await client.query("COMMIT");
    } catch (error) {
      failure = error as Error;
      throw error;
    } finally {
      // Passing an error closes the connection, which also rolls back.
      client.release(failure);
    }
    if (created && this.tablesSeen) {
      console.warn("WARNING: DATA LOSS: recreated the database tables, now empty. Earlier orders are gone.");
    } else {
      console.log(created ? "Created new, empty database tables" : "Database tables already exist");
    }
    this.tablesSeen = true;
  }

  /** Throws unless the database answers and the tables exist. */
  async ping(): Promise<void> {
    await this.recreatingTables(() =>
      this.system.query({ text: "SELECT 1 FROM products LIMIT 1", query_timeout: PING_TIMEOUT_MS } as pg.QueryConfig),
    );
  }

  /** Runs one query for a user request, within REQUEST_TIMEOUT_MS in total. */
  async query<Row extends pg.QueryResultRow>(sql: string, params: unknown[] = []): Promise<Row[]> {
    const deadline = Date.now() + this.requestTimeoutMs;
    return this.recreatingTables(() => this.queryBefore<Row>(deadline, sql, params));
  }

  async close(): Promise<void> {
    await Promise.all([this.requests.end(), this.system.end()]);
  }

  private async queryBefore<Row extends pg.QueryResultRow>(
    deadline: number,
    sql: string,
    params: unknown[],
  ): Promise<Row[]> {
    let client: pg.PoolClient;
    try {
      client = await this.requests.connect();
    } catch (error) {
      if (Date.now() >= deadline - 5) throw new RequestTimeoutError("No free database connection in time");
      throw new DatabaseUnavailableError((error as Error).message);
    }

    let failure: Error | undefined;
    try {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new RequestTimeoutError("No time left to run the query");
      // PostgreSQL itself cancels the work, so a timed-out order is not saved later.
      // query_timeout is a backup for when the database stops answering at all.
      const query_timeout = remaining + 1000;
      await client.query({ text: `SET statement_timeout = ${remaining}`, query_timeout } as pg.QueryConfig);
      const result = await client.query<Row>({ text: sql, values: params, query_timeout } as pg.QueryConfig);
      return result.rows;
    } catch (error) {
      if (errorCode(error) === "57014") throw new RequestTimeoutError("Query cancelled by timeout");
      // Errors reported by PostgreSQL leave the connection usable; anything else may not.
      if (!(error instanceof pg.DatabaseError)) failure = error as Error;
      if (failure && Date.now() >= deadline) throw new RequestTimeoutError(failure.message);
      throw error;
    } finally {
      client.release(failure);
    }
  }

  // The database uses temporary storage, so a replaced database pod starts empty.
  // 42P01 means "table does not exist": create the tables, then try once more.
  private async recreatingTables<T>(work: () => Promise<T>): Promise<T> {
    try {
      const result = await work();
      this.tablesSeen = true;
      return result;
    } catch (error) {
      if (errorCode(error) !== "42P01") throw error;
      // Before the first setup, missing tables are normal and need no warning.
      if (this.tablesSeen) {
        console.warn("WARNING: DATA LOSS: the database tables disappeared while the app was running.");
      }
      await this.ensureSchema();
      return work();
    }
  }
}
