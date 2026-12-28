// Shared helpers. Programs are started directly, never through a shell, so the
// scripts do not depend on which shell you use.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const CHART = path.join(ROOT, "sample-app", "chart");
/** With CONFIGJURY_COPY=<name>, a second clone uses a cluster and a results database of its own. */
const COPY = process.env.CONFIGJURY_COPY ? `-${process.env.CONFIGJURY_COPY}` : "";
if (!/^(-[a-z0-9]{1,20})?$/.test(COPY)) throw new Error("CONFIGJURY_COPY may only have a-z and 0-9, up to 20 letters");
export const CLUSTER = `configjury${COPY}`;
export const RESULTS_DB = `configjury-results-db${COPY}`;
export const RESULTS_VOLUME = `configjury-results-data${COPY}`;
export const RESULTS_PORT = Number(process.env.CONFIGJURY_DB_PORT ?? 55432);
export const OPEN_PORT = Number(process.env.CONFIGJURY_OPEN_PORT ?? 18080);
export const CONTEXT = `kind-${CLUSTER}`;
export const NAMESPACE = "configjury-sample";
export const RELEASE = "sample-app";
export const IMAGE = "configjury/sample-app";
const PASSWORD_OBJECT = "sample-app-db";

/**
 * Runs a program. With `show`, its output goes to the screen; otherwise it is returned.
 * With `detached`, Ctrl+C in the terminal does not reach it, so a cleanup can finish.
 * @param {string} command
 * @param {string[]} args
 * @param {{ input?: string, show?: boolean, detached?: boolean }} [options]
 * @returns {Promise<string>}
 */
export function run(command, args, { input = undefined, show = false, detached = false } = {}) {
  return new Promise((resolve, reject) => {
    const output = show ? "inherit" : "pipe";
    const child = spawn(command, args, {
      cwd: ROOT, detached, stdio: [input === undefined ? "ignore" : "pipe", output, output],
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8").on("data", (text) => (stdout += text));
    child.stderr?.setEncoding("utf8").on("data", (text) => (stderr += text));
    child.on("error", (error) =>
      reject(error.code === "ENOENT" ? new Error(`"${command}" is not installed or not on PATH`) : error),
    );
    child.on("close", (code) => {
      if (code === 0) resolve(stdout);
      else reject(new Error(`${command} ${args.slice(0, 6).join(" ")} failed (exit ${code})\n${stderr.trim()}`));
    });
    if (input !== undefined) {
      child.stdin.on("error", () => {}); // The exit code reports the real problem.
      child.stdin.end(input);
    }
  });
}

// Always name the cluster, so no command can reach another one by accident.
export const kubectl = (args, options) => run("kubectl", ["--context", CONTEXT, ...args], options);
export const helm = (args, options) => run("helm", ["--kube-context", CONTEXT, ...args], options);

export async function clusterExists() {
  return (await run("kind", ["get", "clusters"])).split(/\r?\n/).includes(CLUSTER);
}

export async function requireCluster() {
  if (!(await clusterExists())) throw new Error(`Cluster "${CLUSTER}" does not exist. Run: pnpm run setup`);
}

export async function getJson(args) {
  return JSON.parse(await kubectl([...args, "-o", "json"]));
}

/** Creates the database password Secret once. Later calls keep the existing password. */
export async function ensurePassword(namespace) {
  const found = await kubectl(["get", "secret", PASSWORD_OBJECT, "-n", namespace, "--ignore-not-found", "-o", "name"]);
  if (found.trim()) return false;
  const secret = {
    apiVersion: "v1",
    kind: "Secret",
    metadata: { name: PASSWORD_OBJECT, namespace },
    stringData: { password: randomBytes(24).toString("hex") },
  };
  // Sent through standard input, so it never appears in a file or a process list.
  await kubectl(["create", "-f", "-"], { input: JSON.stringify(secret) });
  return true;
}

export async function readPassword(namespace) {
  const secret = await getJson(["get", "secret", PASSWORD_OBJECT, "-n", namespace]);
  return Buffer.from(secret.data.password, "base64").toString("utf8");
}

export function installApp({ namespace, tag, extra = [], show = false }) {
  return helm(
    ["upgrade", "--install", RELEASE, CHART, "--namespace", namespace,
      "--set-string", `app.image.tag=${tag}`, ...extra, "--wait", "--timeout", "3m"],
    { show },
  );
}

const succeeds = (command, args) => run(command, args).then(() => true, () => false);

/** Downloads an image unless Docker already has it. `source` is the file that names it. */
export async function ensureInDocker(image, label, source) {
  if (await succeeds("docker", ["image", "inspect", image])) {
    console.log(`Already in Docker: ${image}`);
    return;
  }
  console.log(`Downloading ${image}`);
  try {
    await run("docker", ["pull", image], { show: true });
  } catch {
    throw new Error(
      `Could not download the ${label} image "${image}". Docker's reason is shown above.\n` +
        `Nothing was deployed. Check your internet connection and the image name in ${source}, then try again.`,
    );
  }
}

/** Copies an image from Docker into the cluster, unless the cluster already has it. */
export async function loadImage(image) {
  if (await succeeds("docker", ["exec", `${CLUSTER}-control-plane`, "crictl", "inspecti", "-q", image])) {
    console.log(`Already in the cluster: ${image}`);
    return;
  }
  // Public images list many CPU types, but Docker keeps only yours, and
  // "kind load docker-image" fails on the missing ones. So export just yours.
  const platform = (await run("docker", ["image", "inspect", image, "--format", "{{.Os}}/{{.Architecture}}"])).trim();
  const folder = await mkdtemp(path.join(tmpdir(), "configjury-"));
  try {
    const archive = path.join(folder, "image.tar");
    await run("docker", ["save", "--platform", platform, "-o", archive, image]);
    await run("kind", ["load", "image-archive", archive, "--name", CLUSTER], { show: true });
    console.log(`Loaded: ${image}`);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/** Opens a port-forward on a free local port. Returns its URL and a stop function. */
export function portForward(namespace, target = "service/sample-app", port = 80) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "kubectl",
      ["--context", CONTEXT, "port-forward", "-n", namespace, "--address", "127.0.0.1", target, `:${port}`],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("port-forward did not start within 15 seconds"));
    }, 15_000);
    let text = "";
    const read = (chunk) => {
      text += chunk;
      const port = /127\.0\.0\.1:(\d+)/.exec(text)?.[1];
      if (!port) return;
      clearTimeout(timer);
      resolve({ url: `http://127.0.0.1:${port}`, stop: () => child.kill() });
    };
    child.stdout.setEncoding("utf8").on("data", read);
    child.stderr.setEncoding("utf8").on("data", (chunk) => (text += chunk));
    child.on("error", reject);
    child.on("close", () => {
      clearTimeout(timer);
      reject(new Error(`port-forward stopped: ${text.trim()}`));
    });
  });
}

/** Runs a script's main function and turns errors into a short message and exit code 1. */
export async function main(work) {
  try {
    await work();
  } catch (error) {
    console.error(`\nERROR: ${error.message}`);
    process.exitCode = 1;
  }
}
