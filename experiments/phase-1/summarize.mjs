// Turns the raw results into numbers. It reads files only and gives no verdict.
//   node experiments/phase-1/summarize.mjs [--practice]
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "results");
const practice = process.argv.includes("--practice");
const seconds = (ms) => (ms / 1000).toFixed(2);

// The smallest value that at least p% of all values do not exceed.
function percentile(sorted, p) {
  return sorted.length === 0 ? "-" : sorted[Math.ceil((p / 100) * sorted.length) - 1].toFixed(1);
}

// What a user waits for. k6's "duration" leaves out DNS and connecting; "blocked"
// is exactly that part. ("blocked" already contains "connecting".)
const waited = (r) => r.blocked + r.duration;

const rows = [];
const details = [];
for (const name of (await readdir(root)).sort()) {
  if (!(practice ? /^practice-\d+-/ : /^\d+-/).test(name)) continue;
  const read = (file) => readFile(path.join(root, name, file), "utf8");
  const meta = JSON.parse(await read("run.json"));
  const text = await read("k6.txt").catch(() => "");
  const requests = text.split("\n").filter((line) => line.startsWith("REQ ")).map((line) => JSON.parse(line.slice(4)));
  const summary = JSON.parse(await read("k6-summary.json").catch(() => "{}"));
  const failed = requests.filter((r) => !r.ok).sort((a, b) => a.start - b.start);
  const times = requests.filter((r) => r.ok).map(waited).sort((a, b) => a - b);
  const window = failed.length === 0 ? "none failed" : seconds(failed.at(-1).start - failed[0].start);
  const recovery = meta.failure === "none" ? "no failure" : meta.readyAgainAt ? seconds(meta.readyAgainAt - meta.killSentAt) : "never";
  const marker = { true: "yes", false: "NO" }[meta.markerSurvived] ?? "unknown";
  rows.push([
    name, requests.length, failed.length, summary.metrics?.dropped_iterations?.values?.count ?? 0,
    `${((100 * failed.length) / (requests.length || 1)).toFixed(2)}%`, percentile(times, 50), percentile(times, 95), percentile(times, 99),
    percentile(times, 100),
    window, recovery, marker, meta.equipmentProblems.length ? "INVALID" : "valid",
  ]);

  details.push(`${name}: "Created new" lines ${meta.tablesCreated}, DATA LOSS warnings ${meta.dataLossWarnings}, replicas in cluster ${meta.replicasInCluster}`);
  details.push(`  successful requests slower than 500 ms: ${times.filter((ms) => ms > 500).length}, slowest: ${times.at(-1)?.toFixed(0)} ms`);
  for (const problem of meta.equipmentProblems) details.push(`  equipment problem: ${problem}`);
  if (failed.length > 0) {
    if (meta.killSentAt) {
      const before = failed.filter((r) => r.start < meta.killSentAt).length;
      details.push(`  failed requests started ${seconds(failed[0].start - meta.killSentAt)} s to ${seconds(failed.at(-1).start - meta.killSentAt)} s after the deletion (${before} before it)`);
      const during = requests.filter((r) => r.start >= failed[0].start && r.start <= failed.at(-1).start);
      details.push(`  between the first and last failure, ${during.length - failed.length} of ${during.length} requests still succeeded`);
    }
    const reasons = new Map();
    for (const r of failed) {
      const reason = `${r.type}, status ${r.status}: ${r.error}`;
      reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
    }
    for (const [reason, count] of reasons) details.push(`  ${count} x ${reason}`);
  }
}

const header = [
  "Run", "Requests", "Failed", "Dropped", "Failed %", "p50 ms", "p95 ms", "p99 ms", "Max ms", "First to last failure (s)",
  "All copies ready again (s)", "Marker order survived", "Valid?",
];
for (const row of [header, header.map(() => "---"), ...rows]) console.log(`| ${row.join(" | ")} |`);
console.log(`\n${details.join("\n")}`);
