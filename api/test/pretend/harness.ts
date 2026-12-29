// What the tests of the queue share: the real API and worker in a pretend world.
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { readdirSync } from "node:fs";
import path from "node:path";
import { after, afterEach, beforeEach } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { ROOT } from "../sources.ts";
import { endWorld, makeWorld, pretendRunners, read, set, startWorker } from "./world.ts";
import type { TestAnswer } from "../../src/types.ts";

// Each test file has its own world, so the files can run at the same time.
const port = Number(process.env.WORLD_PORT);
export const w = await makeWorld(path.join(ROOT, `node_modules/.cache/world-${port}`), port);
const [{ suggester }, { pretendGitHub }, { createApp }, { connect, QUEUER, READER }, { cancel, listTests }] = await Promise.all([import("../../src/suggest.ts"), import("./github.ts"), import("../../src/app.ts"), import("../../src/database.ts"), import("../../src/queue.ts")]);
export const queue = connect(w.port, QUEUER), results = connect(w.port, READER);
const server = createApp(results.query, { queue, suggest: suggester({ gh: pretendGitHub(w.folder), imageTag: async () => "pretend" }) }).listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
export const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const workers: ChildProcess[] = [];
export const worker = () => { const p = startWorker(w); workers.push(p); return p; };
export const ended = (p: ChildProcess) => p.exitCode !== null || p.signalCode !== null ? Promise.resolve() : new Promise<void>((r) => p.once("exit", () => r()));

export const post = (where: string, body: unknown = {}, headers: Record<string, string> = {}) =>
  fetch(base + where, { method: "POST", headers: { "Content-Type": "application/json", "X-ConfigJury": "1", Origin: base, ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
export const order = (kind = "quick", setting = "control-unused", failure = "stall", requestId: string = randomUUID(), project?: string) => ({ requestId, ...(project && { project }), kind, setting, failure });
export const start = async (...args: Parameters<typeof order>): Promise<number> => { const r = await post("/api/tests", order(...args)); assert.equal(r.status, 201); return (await r.json()).id; };
export const see = async (id: number): Promise<TestAnswer> => (await fetch(`${base}/api/tests/${id}`)).json();
export const until = async (id: number, what: (t: TestAnswer) => boolean, ms = 15_000): Promise<TestAnswer> => {
  for (const end = Date.now() + ms; ; await sleep(20)) {
    const t = await see(id);
    if (what(t)) return t;
    if (Date.now() > end) throw new Error(`still ${JSON.stringify(t)}\n${read(w.folder, `logs/test-${id}.log`)}`);
  }
};
export const nothingLeft = () => {
  assert.deepEqual(readdirSync(path.join(w.folder, "namespaces")), []);
  assert.equal(read(w.folder, "results/.lock"), null);
  assert.deepEqual(pretendRunners(w.folder), []);
};

beforeEach(() => { for (const name of ["problem", "battery", "fail", "worse", "github", "hold"] as const) set(w.folder, name, null); set(w.folder, "speed", "20"); });
/** Always ends every worker. One that ignores the polite way is killed; its runner then stops by itself. */
const stopWorkers = () => Promise.all(workers.splice(0).map(async (p) => {
  p.kill("SIGTERM");
  const force = setTimeout(() => p.kill("SIGKILL"), 10_000);
  await ended(p);
  clearTimeout(force);
}));
afterEach(async () => {
  try {
    for (const { id } of await listTests(queue.query)) await cancel(queue.query, id);
    worker(); // Someone must be there to finish the cancelling.
    for (let i = 0; i < 400 && (await listTests(queue.query)).some((t) => t.state === "running"); i++) await sleep(25);
  } finally {
    await stopWorkers(); // Also if the database is off: a worker left behind would keep the tests from ending.
  }
  nothingLeft();
});
after(async () => {
  try {
    await stopWorkers();
    server.close();
    await Promise.all([queue.close(), results.close()]);
  } finally {
    endWorld(w);
  }
});

