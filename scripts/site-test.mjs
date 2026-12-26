// All tests of the API and the website. The results database must be on; it is only read.
import { spawn } from "node:child_process";
import { ROOT, main } from "./lib.mjs";

const pnpm = (name, args) => new Promise((resolve) => {
  let output = "";
  const child = spawn("pnpm", args, { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", (d) => (output += d));
  child.stderr.on("data", (d) => (output += d));
  child.on("close", (code) => {
    console.log(`${code === 0 ? "PASS" : "FAIL"}  ${name}`);
    const counts = output.match(/^(# (tests|pass|fail) \d+|\s*\d+ (passed|failed|skipped).*)$/gm);
    if (code !== 0) console.log(output); else if (counts) console.log(`      ${counts.map((c) => c.replace("# ", "").trim()).join(", ")}`);
    resolve(code === 0);
  });
});

await main(async () => {
  const { ensureReader } = await import("../api/src/reader.ts");
  console.log(await ensureReader());
  const built = await Promise.all([
    pnpm("Types of the API", ["--filter", "api", "typecheck"]),
    pnpm("Types of the website", ["--filter", "web", "typecheck"]),
    pnpm("Build", ["--filter", "web", "build"]),
    pnpm("Build of the demo", ["--filter", "web", "build:demo"]),
  ]);
  const tested = built.every(Boolean) ? await Promise.all([pnpm("API tests", ["--filter", "api", "test"]), pnpm("Browser tests", ["--filter", "web", "test"])]) : [false];
  if (![...built, ...tested].every(Boolean)) throw new Error("Not everything passed.");
  console.log("\nAll website tests passed.");
});
