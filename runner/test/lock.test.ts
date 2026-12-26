// The runner's lock, with many real processes that reach for it in the same instant.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { takeLock } from "../src/cleanup.ts";

const folder = mkdtempSync(path.join(tmpdir(), "configjury-lock-"));
const file = path.join(folder, ".lock"), name = `configjury-test-${process.pid}`;
after(() => rmSync(folder, { recursive: true }));

const CONTENDER = `
  const { takeLock } = await import(${JSON.stringify(path.join(import.meta.dirname, "../src/cleanup.ts"))});
  process.stdout.write("ready ");
  const at = await new Promise((r) => process.stdin.once("data", (d) => r(Number(d))));
  while (Date.now() < at) {} // All of them wake up in the same millisecond.
  try { await takeLock(...process.argv.slice(1)); process.stdout.write("mine "); setInterval(() => {}, 1000); }
  catch (error) { process.stdout.write(error.message.startsWith("Another runner is active") ? "refused" + (/process (\\d+)/.exec(error.message)?.[1] ?? "") + " " : "error:" + error.message + " "); process.exit(); }`;

/** Starts processes that all take the lock at once, and kills the winner, so that its file stays behind. */
async function race(count: number): Promise<string[]> {
  const all = Array.from({ length: count }, () => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", CONTENDER, file, name], { stdio: ["pipe", "pipe", "inherit"] });
    let said = "";
    child.stdout.setEncoding("utf8").on("data", (d) => (said += d));
    return { child, said: () => said, has: async (n: number) => { while (said.trim().split(" ").length < n) await new Promise((r) => setTimeout(r, 5)); } };
  });
  await Promise.all(all.map((c) => c.has(1)));
  const at = String(Date.now() + 30);
  all.forEach((c) => c.child.stdin.write(at));
  await Promise.all(all.map((c) => c.has(2)));
  const answers = all.map((c) => c.said().replace("ready ", "").trim());
  const winner = all.find((c) => c.said().includes("mine"));
  // Who is refused never hears the number of a dead runner.
  for (const [i, a] of answers.entries()) if (a.startsWith("refused")) { assert.ok(["refused", `refused${winner?.child.pid}`].includes(a), a); answers[i] = "refused"; }
  await Promise.all(all.map((c) => new Promise((r) => { if (c.child.exitCode !== null) return r(0); c.child.once("exit", r); c.child.kill("SIGKILL"); })));
  return answers;
}

test("six processes at the same instant, 20 times, each time after a killed winner: exactly one gets the lock", async () => {
  writeFileSync(file, "999999999"); // Even the first round finds a dead runner's file.
  for (let i = 0; i < 20; i++) {
    const answers = await race(6);
    assert.deepEqual(answers.sort(), ["mine", ...Array(5).fill("refused")], `round ${i + 1}`);
    assert.ok(readFileSync(file, "utf8").length > 0);
  }
});

test("the lock is free again after a release, and its file is gone", async () => {
  const release = await takeLock(file, name);
  assert.equal(readFileSync(file, "utf8"), String(process.pid));
  await assert.rejects(takeLock(file, name), new RegExp(`Another runner is active \\(process ${process.pid}\\)`));
  await release();
  assert.throws(() => readFileSync(file));
  await (await takeLock(file, name))();
});

test("a number that now belongs to another program does not block the lock", async () => {
  writeFileSync(file, "1");
  await (await takeLock(file, name))();
});
