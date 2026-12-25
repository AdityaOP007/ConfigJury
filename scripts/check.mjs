import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parseAllDocuments } from "yaml";
import {
  CHART, NAMESPACE, RELEASE, ROOT, ensurePassword, getJson, helm, installApp, kubectl, main, portForward,
  readPassword, requireCluster, run,
} from "./lib.mjs";

const POD = "Deployment/sample-app.spec.template.spec.containers[app]";
// Each removable setting: its name in values.yaml, and the only place in the final YAML that may change.
const SETTINGS = {
  memoryLimit: `${POD}.resources.limits.memory`,
  cpuLimit: `${POD}.resources.limits.cpu`,
  livenessProbe: `${POD}.livenessProbe`,
  readinessProbe: `${POD}.readinessProbe`,
  replicas: "Deployment/sample-app.spec.replicas",
  dbPoolSize: `${POD}.env[DB_POOL_SIZE]`,
  requestTimeoutMs: `${POD}.env[REQUEST_TIMEOUT_MS]`,
};
const OPTIONAL_ENV = ["DB_POOL_SIZE", "REQUEST_TIMEOUT_MS"];

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function request(url, { status = 200, ...options } = {}) {
  const response = await fetch(url, { signal: AbortSignal.timeout(15_000), ...options });
  const text = await response.text();
  assert(response.status === status, `${url} returned ${response.status}, expected ${status}: ${text.slice(0, 200)}`);
  return { response, text };
}

async function placeAndReadOrder(url) {
  const order = { customerName: `Check <b>${randomBytes(3).toString("hex")}</b>`, productId: 2, quantity: 3 };
  const created = await request(`${url}/api/orders`, {
    method: "POST",
    status: 201,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(order),
  });
  const { id } = JSON.parse(created.text);
  const saved = JSON.parse((await request(`${url}/api/orders/${id}`)).text);
  for (const key of Object.keys(order)) {
    assert(saved[key] === order[key], `order ${id}: ${key} was sent as ${order[key]} but read back as ${saved[key]}`);
  }
  return id;
}

// ---- 1 ----
async function everythingReady() {
  const [app, database] = await Promise.all(
    ["sample-app", "sample-app-postgres"].map((name) => getJson(["get", "deployment", name, "-n", NAMESPACE])),
  );
  const ready = [app, database].map((d) => d.status.readyReplicas ?? 0);
  assert(ready[0] === 3 && ready[1] === 1, `app copies ready: ${ready[0]}/3, database ready: ${ready[1]}/1`);
  return "app 3/3, database 1/1";
}

// ---- 2 ----
async function pagesLoad(url) {
  const [products, order] = await Promise.all([request(`${url}/`), request(`${url}/order`)]);
  assert(products.text.includes("Coffee mug"), "the products page does not list the products");
  assert(/<form[^>]*action="\/order"/.test(order.text), "the order page has no form");
  return "/ lists products, /order shows the form";
}

// ---- 3 ----
async function orderWorks(url) {
  const apiId = await placeAndReadOrder(url);
  const placed = await request(`${url}/order`, {
    method: "POST",
    status: 303,
    redirect: "manual",
    body: new URLSearchParams({ customerName: "<script>x</script>", productId: "1", quantity: "2" }),
  });
  const { text } = await request(new URL(placed.response.headers.get("location"), url));
  const pageId = /id="order-id">(\d+)</.exec(text)?.[1];
  assert(pageId, "the confirmation page does not show an order ID");
  assert(text.includes("&lt;script&gt;x") && !text.includes("<script>x"), "the customer name was not escaped");
  return `JSON API order ${apiId}, web form order ${pageId}`;
}

// ---- 4 ----
// Turns YAML into a flat map such as "Deployment/sample-app.spec.replicas" -> 3.
// List items with a name use it as their key, so removing one does not shift the others.
function flatten(value, prefix, result) {
  const children = Array.isArray(value)
    ? value.map((item, i) => [`[${item?.name ?? i}]`, item])
    : value !== null && typeof value === "object"
      ? Object.entries(value).map(([key, item]) => [`.${key}`, item])
      : [];
  if (children.length === 0) {
    assert(!result.has(prefix), `duplicate field ${prefix}`);
    result.set(prefix, value);
  }
  for (const [key, item] of children) flatten(item, prefix + key, result);
  return result;
}

async function render(tag, removed) {
  const sets = removed.flatMap((name) => ["--set", `app.${name}=null`]);
  const yaml = await helm(["template", RELEASE, CHART, "-n", NAMESPACE, "--set-string", `app.image.tag=${tag}`, ...sets]);
  const fields = new Map();
  for (const document of parseAllDocuments(yaml)) {
    assert(document.errors.length === 0, `invalid YAML: ${document.errors[0]?.message}`);
    const object = document.toJS();
    if (object) flatten(object, `${object.kind}/${object.metadata.name}`, fields);
  }
  // Ask the real cluster to validate it, without changing anything.
  await kubectl(
    ["apply", "-n", NAMESPACE, "--server-side", "--dry-run=server", "--validate=strict", "--force-conflicts",
      "--field-manager=configjury-check", "-f", "-"],
    { input: yaml },
  );
  return fields;
}

function compare(name, before, after) {
  const target = SETTINGS[name];
  const belongs = (field) => field === target || field.startsWith(`${target}.`) || field.startsWith(`${target}[`);
  const expected = [...before.keys()].filter(belongs);
  assert(expected.length > 0, `${name}: ${target} is not in the normal YAML, so removing it proves nothing`);
  const left = [...after.keys()].filter(belongs);
  assert(left.length === 0, `${name}: still present: ${left.join(", ")}`);
  const missing = [...before.keys()].filter((field) => !after.has(field) && !belongs(field));
  const added = [...after.keys()].filter((field) => !before.has(field));
  const changed = [...after.keys()].filter((f) => before.has(f) && !isDeepStrictEqual(before.get(f), after.get(f)));
  const unrelated = [...missing, ...added, ...changed];
  assert(unrelated.length === 0, `${name}: unrelated fields changed: ${unrelated.join(", ")}`);
}

async function settingsRemovable(tag) {
  const names = Object.keys(SETTINGS);
  const [normal, ...variants] = await Promise.all([render(tag, []), ...names.map((name) => render(tag, [name]))]);
  names.forEach((name, i) => compare(name, normal, variants[i]));
  return `${names.length} settings removed one at a time: ${names.join(", ")}`;
}

// ---- 5 ----
async function worksWithoutOptionalEnv(tag) {
  const namespace = `configjury-check-${randomBytes(4).toString("hex")}`;
  let forward;
  // "create" fails if the name exists, so the delete below only removes our own namespace.
  await kubectl(["create", "namespace", namespace]);
  try {
    await ensurePassword(namespace);
    await installApp({ namespace, tag, extra: ["--set", "app.dbPoolSize=null", "--set", "app.requestTimeoutMs=null"] });
    const pods = await getJson(["get", "pods", "-n", namespace, "-l", "app.kubernetes.io/name=sample-app"]);
    const env = pods.items.flatMap((pod) => pod.spec.containers[0].env.map((item) => item.name));
    assert(env.includes("DB_HOST"), "could not read the pod's environment");
    assert(!OPTIONAL_ENV.some((name) => env.includes(name)), "an optional environment value is still set");
    forward = await portForward(namespace);
    const id = await placeAndReadOrder(forward.url);
    return `order ${id} placed in ${namespace}, which is now deleted`;
  } finally {
    forward?.stop();
    await kubectl(["delete", "namespace", namespace, "--wait=true", "--timeout=90s"]);
  }
}

// ---- 6 ----
const SECRET_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{36}|github_pat_\w{60,}|npm_[A-Za-z0-9]{36})\b/,
  // A password-like name given a fixed value in quotes, then the same without quotes.
  /(password|passwd|secret|token|api_?key)["']?\s*[:=]\s*["'][^"'\s${}]{6,}["']/i,
  /^\s*[\w-]*(password|passwd|api_?key)\s*[:=]\s*[^\s"'${}&|<>()\[\],;]{6,}\s*$/i,
  /postgres(ql)?:\/\/[^:\s/]+:[^@\s$]+@/i,
];

async function noSecrets() {
  const password = await readPassword(NAMESPACE);
  const list = async (args) => (await run("git", ["ls-files", "-z", ...args])).split("\0").filter(Boolean);
  // Files that are new but not ignored are included, because they are what you would commit next.
  const [tracked, untracked] = await Promise.all([list(["--cached"]), list(["--others", "--exclude-standard"])]);
  const problems = [];
  await Promise.all(
    [...tracked, ...untracked].map(async (file) => {
      if (/(^|\/)\.env(\.|$)|\.(pem|key|p12)$/.test(file)) problems.push(`${file} (secret file type)`);
      const text = await readFile(path.join(ROOT, file), "utf8").catch((error) => {
        if (error.code === "ENOENT") return ""; // Deleted, but still listed by Git.
        throw error;
      });
      if (text.includes(password)) problems.push(`${file} (contains the live database password)`);
      text.split(/\r?\n/).forEach((line, i) => {
        if (SECRET_PATTERNS.some((pattern) => pattern.test(line))) problems.push(`${file}:${i + 1}`);
      });
    }),
  );
  assert(problems.length === 0, `possible secrets: ${problems.join(", ")}`);
  return `${tracked.length} tracked and ${untracked.length} new files scanned`;
}

await main(async () => {
  await requireCluster();
  // Keep running after Ctrl+C, so that check 5 still deletes its namespace.
  process.on("SIGINT", () => console.log("Stopping after cleanup..."));

  const deployment = await getJson(["get", "deployment", "sample-app", "-n", NAMESPACE]).catch(() => {
    throw new Error("The app is not deployed. Run: pnpm run deploy");
  });
  const tag = deployment.spec.template.spec.containers[0].image.split(":").pop();
  const forward = portForward(NAMESPACE);
  forward.catch(() => {}); // Checks 2 and 3 report this error.

  // The checks do not depend on each other, so they run at the same time.
  const checks = [
    ["All 3 app copies and the database are ready", everythingReady()],
    ["Both pages load", forward.then(({ url }) => pagesLoad(url))],
    ["An order can be placed and read back", forward.then(({ url }) => orderWorks(url))],
    ["Each setting can be removed on its own", settingsRemovable(tag)],
    ["The app works without the optional environment values", worksWithoutOptionalEnv(tag)],
    ["No secrets in tracked files", noSecrets()],
  ];
  const results = await Promise.allSettled(checks.map(([, work]) => work));
  await forward.then(({ stop }) => stop(), () => {});

  results.forEach((result, i) => {
    const passed = result.status === "fulfilled";
    console.log(`${passed ? "PASS" : "FAIL"}  ${i + 1}. ${checks[i][0]}`);
    console.log(`      ${passed ? result.value : result.reason.message.replaceAll("\n", "\n      ")}`);
  });
  const failed = results.filter((result) => result.status === "rejected").length;
  console.log(failed === 0 ? "\nAll 6 checks passed." : `\n${failed} of 6 checks failed.`);
  if (failed > 0) process.exitCode = 1;
});
