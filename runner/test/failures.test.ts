import assert from "node:assert/strict";
import { test } from "node:test";
import { readFacts } from "../src/chart.ts";
import { loadExperiment } from "../src/config.ts";
import { freezeProblems, loadSeconds, stallProblems, type FrozenSample } from "../src/failures.ts";
import { VERDICT_FAILURES } from "../src/plan.ts";
import { loadProject } from "../src/project.ts";

const shop = await readFacts(await loadProject("sample-shop"));

const seen = (state: string, switches = 7, cpu = 3): FrozenSample => ({ t: 1, state, switches, cpu });
const stopped = Array.from({ length: 10 }, () => seen("T"));

test("the load lasts as long as the rules say", async () => {
  assert.deepEqual(["none", "gentle", "crash", "freeze", "stall"].map((f) => loadSeconds(f as "none", shop)), [90, 90, 90, 120, 60]);
});
test("a freeze is proven only if the process was stopped and idle all the time", () => {
  assert.deepEqual(freezeProblems(stopped), []);
  assert.deepEqual(freezeProblems([...stopped, seen("gone")]), []);
  assert.deepEqual(freezeProblems([...stopped, seen("R", 9), seen("gone")]), [], "the last look may catch the kill");
  assert.equal(freezeProblems([...stopped, seen("S"), seen("T")]).length, 1);
  assert.equal(freezeProblems([...stopped, seen("T", 8), seen("T", 8)]).length, 1);
  assert.equal(freezeProblems([...stopped, seen("T", 7, 4), seen("T", 7, 4)]).length, 1);
  assert.equal(freezeProblems([]).length, 1);
});
test("the lock must last 15 seconds", () => {
  assert.deepEqual(stallProblems({ lockedAt: 0, releasedAt: 15_002 }), []);
  assert.equal(stallProblems({ lockedAt: 0, releasedAt: 9000 }).length, 1);
  assert.equal(stallProblems({ lockedAt: 0, releasedAt: 17_000 }).length, 1);
});
test("the experiments in settings.yaml are valid, and an unknown one is refused", async () => {
  const { settings } = await loadProject("sample-shop");
  assert.deepEqual((await loadExperiment("phase-3b", settings, VERDICT_FAILURES)).tests, {
    freeze: ["liveness-probe", "readiness-probe", "control-unused"], stall: ["db-pool-size", "request-timeout", "control-unused"],
  });
  await assert.rejects(loadExperiment("nope", settings, VERDICT_FAILURES));
});
