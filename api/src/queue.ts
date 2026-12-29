// The queue, as the website sees it: start, cancel and list. The worker does the rest.
import { SHOP } from "./projects.ts";
import { isAllowed } from "./choices.ts";
import type { Database, Query } from "./database.ts";
import type { Failure, TestKind, TestState } from "./types.ts";

export const MAX_OPEN = 10;
/** The worker holds this lock while it lives. PostgreSQL gives it to one worker only. */
export const WORKER_LOCK = [4170, 1] as const;

export interface Row {
  id: number; project: string; kind: TestKind; setting: string; failure: Failure; state: TestState;
  created_at: Date; started_at: Date | null; finished_at: Date | null; cancel_requested_at: Date | null;
  batch: string | null; problem: string | null; warning: string | null;
  progress: { position: number; attempt: number; again?: boolean; step: "install" | "load" | "failure" | "cleanup"; stepStartedAt: string } | null;
  crashes: number;
  development: boolean;
}
// An id is a bigint, which would arrive as text.
const COLUMNS = "id::int AS id, project, kind, setting, failure, state, created_at, started_at, finished_at, cancel_requested_at, batch, problem, warning, progress, crashes, development";

export interface StartRequest { requestId: string; project: string; kind: TestKind; setting: string; failure: Failure }

/** Accepts exactly the known names, and nothing else. Without a project, the sample shop is meant. */
export async function readStart(body: unknown): Promise<StartRequest | null> {
  if (typeof body !== "object" || body === null || !/^failure,kind,(project,)?requestId,setting$/.test(Object.keys(body).sort().join())) return null;
  const { requestId, project = SHOP, kind, setting, failure } = body as Record<string, unknown>;
  if (typeof requestId !== "string" || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(requestId)) return null;
  if (kind !== "quick" && kind !== "full") return null;
  if (typeof setting !== "string" || typeof failure !== "string" || typeof project !== "string" || !(await isAllowed(project, setting, failure))) return null;
  return { requestId, project, kind, setting, failure: failure as Failure };
}

export class QueueFull extends Error {}

export async function start(database: Database, { requestId, project, kind, setting, failure }: StartRequest): Promise<number> {
  return database.together(async (query) => {
    // One start at a time, so that two at once cannot both take the last place.
    await query("LOCK TABLE queue.tests IN SHARE ROW EXCLUSIVE MODE");
    const [same] = await query<{ id: number }>("SELECT id::int AS id FROM queue.tests WHERE request_id = $1", [requestId]);
    if (same) return same.id;
    const [open] = await query<{ n: number }>("SELECT count(*)::int AS n FROM queue.tests WHERE state IN ('waiting', 'running')");
    if (open!.n >= MAX_OPEN) throw new QueueFull();
    const [made] = await query<{ id: number }>("INSERT INTO queue.tests (request_id, project, kind, setting, failure) VALUES ($1, $2, $3, $4, $5) RETURNING id::int AS id", [requestId, project, kind, setting, failure]);
    return made!.id;
  });
}

/** A waiting test ends at once. A running one is stopped by the worker. Null: there is no such test. */
export async function cancel(query: Query, id: number): Promise<boolean | null> {
  const changed = await query(`
    UPDATE queue.tests SET cancel_requested_at = coalesce(cancel_requested_at, now()),
      finished_at = CASE WHEN state = 'waiting' THEN now() END,
      problem = CASE WHEN state = 'waiting' THEN NULL ELSE problem END,
      state = CASE WHEN state = 'waiting' THEN 'cancelled' ELSE state END
    WHERE id = $1 AND state IN ('waiting', 'running') RETURNING id`, [id]);
  if (changed.length > 0) return true;
  return (await query("SELECT 1 FROM queue.tests WHERE id = $1", [id])).length > 0 ? false : null;
}

export const findTest = async (query: Query, id: number): Promise<Row | null> =>
  (await query<Row>(`SELECT ${COLUMNS} FROM queue.tests WHERE id = $1`, [id]))[0] ?? null;
/** Everything that is open, and the newest finished ones. */
export const listTests = async (query: Query): Promise<Row[]> =>
  query<Row>(`(SELECT ${COLUMNS} FROM queue.tests WHERE state IN ('waiting', 'running'))
    UNION ALL (SELECT ${COLUMNS} FROM queue.tests WHERE state NOT IN ('waiting', 'running') ORDER BY id DESC LIMIT 200) ORDER BY id`);
export const workerIsOn = async (query: Query): Promise<boolean> =>
  (await query("SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND classid = $1 AND objid = $2 AND granted", [...WORKER_LOCK])).length > 0;

export { COLUMNS };
