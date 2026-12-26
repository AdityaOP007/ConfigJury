// Starts the website. Live: with the API and the results database. --demo: with saved files only.
import { spawnSync } from "node:child_process";
import http from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { ROOT, main } from "./lib.mjs";

const demo = process.argv.includes("--demo");
const PORT = Number(process.env.SITE_PORT ?? (demo ? 4171 : 4170));
const HOST = "127.0.0.1"; // Never reachable from another computer.
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".woff2": "font/woff2", ".svg": "image/svg+xml" };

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
      const wanted = path.join(folder, path.normalize(decodeURIComponent(new URL(req.url, "http://x").pathname)));
      const file = wanted.endsWith(path.sep) ? path.join(wanted, "index.html") : wanted;
      const body = file.startsWith(folder) ? await readFile(file).catch(() => null) : null;
      res.writeHead(body ? 200 : 404, { "Content-Type": TYPES[path.extname(file)] ?? "text/plain" }).end(body ?? "Not found");
    };
  } else {
    const [{ ensureReader }, { connect }, { createApp }] = await Promise.all([
      import("../api/src/reader.ts"), import("../api/src/database.ts"), import("../api/src/app.ts"),
    ]);
    console.log(await ensureReader());
    handler = createApp(connect(Number(process.env.RESULTS_DB_PORT ?? 55432)).query, path.join(ROOT, "web/dist"));
  }
  const server = http.createServer((req, res) => {
    Promise.resolve(handler(req, res)).catch(() => res.writeHead(400).end());
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(PORT, HOST, resolve)).catch((error) => {
    throw new Error(error.code === "EADDRINUSE" ? `Port ${PORT} is already in use. Is the website already running?` : error.message);
  });
  console.log(`Open http://${HOST}:${PORT} in your browser${demo ? " (saved results, no database)" : ""}. Press Ctrl+C to stop.`);
});
