// The load test of every app: pretend visitors, 20 requests per second. What they ask for and
// which answers are right comes from the app's configjury.yaml.
import http from "k6/http";
import exec from "k6/execution";

const { base, visitors, order } = JSON.parse(__ENV.PLAN);
const byName = Object.fromEntries(visitors.map((v) => [v.name, v]));

export const options = {
  scenarios: {
    visitors: {
      // Starts 20 requests every second, however slowly the app answers.
      executor: "constant-arrival-rate",
      rate: 20,
      timeUnit: "1s",
      duration: `${__ENV.LOAD_SECONDS}s`,
      // Enough for 6 seconds of hanging requests (120), plus some spare.
      preAllocatedVUs: 150,
      maxVUs: 150,
      gracefulStop: "10s",
    },
  },
  // A new connection for every request, so Kubernetes picks a copy each time.
  noConnectionReuse: true,
  noVUConnectionReuse: true,
};

/** Before the load: can a pod of this namespace reach the internet? It must not. */
export function setup() {
  const { status } = http.get("https://1.1.1.1/", { timeout: "2s", redirects: 0 });
  console.log(`INTERNET ${status === 0 ? "blocked" : "open"}`);
}

/** Finds "0.name" or "length" in a JSON answer. */
const find = (body, path) => path.split(".").reduce((at, key) => at?.[key], body);

function isCorrect(res, { status, contains, json, has, header }) {
  if (res.status !== status) return false;
  if (contains !== undefined && !(res.body || "").includes(contains)) return false;
  for (const [name, text] of Object.entries(header || {})) {
    const found = Object.keys(res.headers).find((h) => h.toLowerCase() === name.toLowerCase());
    if (!found || !res.headers[found].includes(text)) return false;
  }
  if (json === undefined && has === undefined) return true;
  const body = res.json();
  if ((has || []).some((path) => [undefined, null, ""].includes(find(body, path)))) return false;
  return Object.entries(json || {}).every(([path, value]) => JSON.stringify(find(body, path)) === JSON.stringify(value));
}

export default function () {
  const n = exec.scenario.iterationInTest;
  const type = order[n % order.length];
  const { method, path, json, form, expect } = byName[type];
  const params = { timeout: "6s", redirects: 0, headers: json === undefined ? {} : { "Content-Type": "application/json" } };
  const body = json === undefined ? form || null : JSON.stringify(json);
  const start = Date.now();
  const res = http.request(method, base + path, body, params);
  const end = Date.now();
  let ok = false;
  try {
    ok = isCorrect(res, expect);
  } catch (_) {
    // The body was not the expected JSON, so the request failed.
  }
  const { blocked, connecting, duration } = res.timings;
  const line = { n, type, start, end, status: res.status, ok, blocked, connecting, duration };
  if (!ok) line.error = String(res.error || res.body || "wrong answer").slice(0, 200);
  console.log(`REQ ${JSON.stringify(line)}`);
}

export function handleSummary(data) {
  return { stdout: `\nSUMMARY ${JSON.stringify(data)}\n` };
}
