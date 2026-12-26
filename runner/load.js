// The runner's load test. It is Phase 1's test plus the web pages and the order form,
// at the same 20 requests per second.
import http from "k6/http";
import exec from "k6/execution";

const BASE = "http://sample-app";
const params = { timeout: "6s" }; // The app itself gives up after 5 seconds.
const form = { timeout: "6s", redirects: 0 }; // The answer to a form is itself a redirect.
const json = { timeout: "6s", headers: { "Content-Type": "application/json" } };

export const options = {
  scenarios: {
    shop: {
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

// Each returns [response, was the answer correct?]
const requests = {
  products() {
    const res = http.get(`${BASE}/api/products`, params);
    return [res, () => res.status === 200 && res.json().length === 4];
  },
  newOrder() {
    const body = JSON.stringify({ customerName: "k6", productId: 1, quantity: 1 });
    const res = http.post(`${BASE}/api/orders`, body, json);
    return [res, () => res.status === 201 && res.json().id > 0];
  },
  readOrder() {
    const res = http.get(`${BASE}/api/orders/${__ENV.MARKER_ID}`, params);
    return [res, () => res.status === 200 && res.json().customerName === __ENV.MARKER_NAME];
  },
  home() {
    const res = http.get(`${BASE}/`, params);
    return [res, () => res.status === 200 && res.body.includes("Coffee mug")];
  },
  orderPage() {
    const res = http.get(`${BASE}/order`, params);
    return [res, () => res.status === 200 && res.body.includes('action="/order"')];
  },
  formOrder() {
    const res = http.post(`${BASE}/order`, { customerName: "k6", productId: "1", quantity: "1" }, form);
    return [res, () => res.status === 303 && /placed=\d+$/.test(res.headers.Location)];
  },
};
// The same fixed pattern in every run: 70% use the API (30% product reads, 20% new orders,
// 20% order reads), 20% open one of the two pages, and 10% order with the form.
const PATTERN = [
  "products", "newOrder", "home", "readOrder", "products",
  "orderPage", "newOrder", "products", "readOrder", "formOrder",
];

export default function () {
  const n = exec.scenario.iterationInTest;
  const type = PATTERN[n % PATTERN.length];
  const start = Date.now();
  const [res, isCorrect] = requests[type]();
  const end = Date.now();
  let ok = false;
  try {
    ok = isCorrect();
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
