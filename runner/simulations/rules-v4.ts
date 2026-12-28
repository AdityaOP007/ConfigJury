// How often would the rules give a wrong verdict? Invented crash tests, judged by the real code of the rules.
//   node runner/simulations/rules-v4.ts [tests per line, 50000 if missing: about 40 seconds]
// No run of any real batch is used, and nothing is saved. The numbers are only as good as the model:
//   - A crashed copy keeps getting its half of the 20 requests per second until the next whole second.
//     So all three copies of a round lose about the same number, and chance decides the rest.
//   - An "accident" adds 10 or more affected requests to one run (10 + on average 25 more).
//     Half of the accidents come with a noisy mark. 4% of the runs are noisy without any accident.
//   - Without the line, each run has a number of extra affected requests around "real effect".
import { judgeFailure, rulesFor, RULES, type Round } from "../src/verdict.ts";

const TESTS = Number(process.argv[2] ?? 50_000);
let state = 20261228;
/** Mulberry32: the same numbers on every computer. */
function random(): number {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
}
const normal = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
function poisson(mean: number): number {
  if (mean > 60) return Math.max(0, Math.round(mean + Math.sqrt(mean) * normal()));
  let [n, p] = [0, random()];
  for (const end = Math.exp(-mean); p > end; n++) p *= random();
  return n;
}

function run(momentMs: number, accidents: number, effect: number): { affected: number; noisy: boolean } {
  const moment = momentMs + 15 * normal(); // The real runs came within 50 ms.
  const outage = moment < 0 ? -moment : 1000 - moment;
  let affected = 0;
  for (let i = 0; i < Math.round((outage / 1000) * 20); i++) if (random() < 0.5) affected++;
  const accident = random() < accidents;
  if (accident) affected += 10 + Math.round(-25 * Math.log(1 - random()));
  return { affected: affected + (effect > 0 ? poisson(effect) : 0), noisy: random() < (accident ? 0.5 : 0.04) };
}

function one(version: 3 | 4, accidents: number, effect: number) {
  const rounds = Array.from({ length: RULES.rounds }, (_, i): Round => {
    const moment = i * 100 + (version === 4 ? 50 : 0);
    const three = () => [run(moment, accidents, 0), run(moment, accidents, 0), run(moment, accidents, effect)];
    let runs = three();
    const repeated = version === 4 && runs.some((r) => r.noisy);
    if (repeated) runs = three();
    const [a, b, c] = runs.map((r) => r.affected) as [number, number, number];
    return { extra: version === 4 ? c - Math.max(a, b) : c - a, secondExtra: b - a, tested: true, lostRecovery: false, secondDiffers: false, repeated };
  });
  return judgeFailure(rounds, rulesFor(version, "crash", { crash: 10 })).verdict;
}

const percent = (n: number) => (n === 0 ? "0" : n / TESTS < 0.0001 ? "< 0.01%" : `${((100 * n) / TESTS).toFixed(n / TESTS < 0.01 ? 2 : 1)}%`);
const rows = [["Real effect", "Accidents", "v3 NEEDED", "v3 NO EFFECT", "v3 UNPROVEN", "v4 NEEDED", "v4 NO EFFECT", "v4 UNPROVEN", "Wrong in v4"]];
const wrong = { NEEDED: 0, "NO EFFECT FOUND": 0, none: 0, some: 0 };
for (const effect of [0, 5, 10, 15, 20, 30, 50, 120]) for (const accidents of [0, 0.02, 0.05, 0.1, 0.2]) {
  const cells = ([3, 4] as const).map((version) => {
    const count = { NEEDED: 0, "NO EFFECT FOUND": 0, UNPROVEN: 0 };
    for (let i = 0; i < TESTS; i++) count[one(version, accidents, effect)]++;
    return count;
  });
  const bad = effect === 0 ? "NEEDED" : effect >= 10 ? "NO EFFECT FOUND" : null; // Below the limit, no answer is called wrong.
  if (bad) { wrong[bad] += cells[1]![bad]; wrong[bad === "NEEDED" ? "none" : "some"] += TESTS; }
  rows.push([String(effect), `${accidents * 100}%`, ...cells.flatMap((c) => [c.NEEDED, c["NO EFFECT FOUND"], c.UNPROVEN].map(percent)), bad ? percent(cells[1]![bad]) : "-"]);
}
console.log(`${TESTS} invented tests per line and version.\n`);
console.log([rows[0]!, rows[0]!.map(() => "---"), ...rows.slice(1)].map((r) => `| ${r.join(" | ")} |`).join("\n"));
console.log(`\nVersion 4, wrong NEEDED: ${wrong.NEEDED} of ${wrong.none} tests of a line that does nothing.`);
console.log(`Version 4, wrong NO EFFECT FOUND: ${wrong["NO EFFECT FOUND"]} of ${wrong.some} tests of a line with a real effect of 10 or more.`);
