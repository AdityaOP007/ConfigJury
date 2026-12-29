// Starts the website. Live: with the API, the results database and the worker that runs the tests.
// --demo: with saved files only, and nothing that could start a test.
import { spawn, spawnSync } from "node:child_process";
import http from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { RESULTS_DB, ROOT, main, run } from "./lib.mjs";

const demo = process.argv.includes("--demo");
const withWorker = !demo && !process.argv.includes("--no-worker");
const PORT = Number(process.env.SITE_PORT ?? (demo ? 4171 : 4170));
const HOST = "127.0.0.1"; // Never reachable from another computer.
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".woff2": "font/woff2", ".svg": "image/svg+xml", ".png": "image/png" };

/** After a restart of the laptop the results database is off. Starts it, if it exists. */
async function startDatabase() {
  const name = RESULTS_DB;
  const state = (await run("docker", ["inspect", "-f", "{{.State.Status}}", name]).catch(() => "")).trim();
  if (state !== "exited" && state !== "created") return;
  await run("docker", ["start", name]);
  for (let i = 0; i < 60; i++) {
    if (await run("docker", ["exec", name, "pg_isready", "-U", "configjury"]).then(() => true, () => false)) break;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  console.log("Started the results database.");
}

/** The worker is a process of its own. If it dies, a new one carries on. */
function startWorker() {
  let stopping = false, child;
  const launch = () => {
    child = spawn(process.execPath, [path.join(ROOT, "api/src/worker.ts"), "--with-website"], { cwd: ROOT, stdio: ["pipe", "inherit", "inherit"], detached: true });
    child.stdin.on("error", () => {});
    child.on("exit", () => { if (!stopping) setTimeout(launch, 2000); });
  };
  launch();
  let asked = false;
  const stop = () => {
    if (asked) return;
    asked = stopping = true;
    console.log("\nStopping. A running test is cleaned up first, which can take a minute. It goes on at the next start.");
    if (child.exitCode !== null || child.signalCode !== null) process.exit();
    child.on("exit", () => process.exit());
    child.kill("SIGTERM");
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, stop);
}

await main(async () => {
  if (!process.argv.includes("--no-build")) {
    console.log("Building the website...");
    const built = spawnSync("pnpm", ["--filter", "web", demo ? "build:demo" : "build"], { cwd: ROOT, encoding: "utf8" });
    if (built.status !== 0) throw new Error(`The website could not be built:\n${built.stdout}${built.stderr}`);
  }
  let handler;
  if (demo) {
    // A plain file server on purpose: it proves that the demo needs nothing else.
    const folder = path.join(ROOT, "web/dist-demo");
    handler = async (req, res) => {
      if (req.method !== "GET" && req.method !== "HEAD") return res.writeHead(405).end();
      const wanted = path.join(folder, path.normalize(decodeURIComponent(new URL(req.url, "http://x").pathname)));
      const file = wanted.endsWith(path.sep) ? path.join(wanted, "index.html") : wanted;
      const body = file.startsWith(folder) ? await readFile(file).catch(() => null) : null;
      res.writeHead(body ? 200 : 404, { "Content-Type": TYPES[path.extname(file)] ?? "text/plain" }).end(body ?? "Not found");
    };
  } else {
    const [{ ensureUsers }, { connect, PORT: DATABASE, QUEUER }, { createApp }, { suggester }, { allProjects }] = await Promise.all([
      import("../api/src/users.ts"), import("../api/src/database.ts"), import("../api/src/app.ts"), import("../api/src/suggest.ts"), import("../api/src/projects.ts"),
    ]);
    if (withWorker) {
      await startDatabase();
      console.log(await ensureUsers());
    }
    // Reading the charts takes a moment. Done before the first page, nobody waits for it there. If it fails, the page says why.
    await allProjects().catch(() => {});
    handler = createApp(connect().query, { website: path.join(ROOT, "web/dist"), queue: connect(DATABASE, QUEUER), suggest: suggester() });
  }
  const server = http.createServer((req, res) => {
    Promise.resolve(handler(req, res)).catch(() => res.writeHead(400).end());
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(PORT, HOST, resolve)).catch((error) => {
    throw new Error(error.code === "EADDRINUSE" ? `Port ${PORT} is already in use. Is the website already running?` : error.message);
  });
  if (withWorker) startWorker();
  console.log(`Open http://${HOST}:${PORT} in your browser${demo ? " (saved results, no database)" : ""}. Press Ctrl+C to stop.`);
});
