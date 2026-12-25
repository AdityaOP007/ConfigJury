// Does ONE run by hand and stops. It knows only the "replicas" setting, starts
// no other runs and gives no verdict.
//   node experiments/phase-1/run.mjs <normal|test> <none|kill> [--practice]
import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { parse } from "yaml";
import {
  CONTEXT, NAMESPACE, RELEASE, ensureInDocker, ensurePassword, getJson, helm, installApp, kubectl, loadImage, main,
  portForward, requireCluster,
} from "../../scripts/lib.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const NAMESPACES = { normal: "configjury-p1-normal", test: "configjury-p1-test" };
const COPIES = { normal: 3, test: 1 };
const APP = "app.kubernetes.io/name=sample-app";

const [copy, failure, flag] = process.argv.slice(2);
const practice = flag === "--practice";
const loadSeconds = practice ? 30 : 90;
const killAfterMs = practice ? 10_000 : 30_000;

const log = (text) => console.log(`${new Date().toISOString().slice(11, 23)}  ${text}`);
const nameOf = (pod) => pod.metadata.name;
const labelOf = (pod) => pod.metadata.labels["app.kubernetes.io/name"];
const isReady = (pod) =>
  !pod.metadata.deletionTimestamp && pod.status.conditions?.some((c) => c.type === "Ready" && c.status === "True");

async function newResultsFolder() {
  const root = path.join(HERE, "results");
  const pattern = practice ? /^practice-(\d+)-/ : /^(\d+)-/;
  const numbers = (await readdir(root)).map((name) => Number(pattern.exec(name)?.[1] ?? 0));
  const number = String(Math.max(0, ...numbers) + 1).padStart(2, "0");
  const folder = path.join(root, `${practice ? "practice-" : ""}${number}-${copy}-${failure}`);
  await mkdir(folder);
  return folder;
}

/** Saves a pod's log as it is written, because a force-deleted pod's log is gone afterwards. */
function followLog(namespace, pod, file, onText) {
  const child = spawn("kubectl", ["--context", CONTEXT, "logs", "-f", "-n", namespace, pod], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  const out = createWriteStream(file);
  child.stdout.setEncoding("utf8").on("data", (text) => {
    out.write(text);
    onText?.(text);
  });
  child.stderr.setEncoding("utf8").on("data", (text) => out.write(`[kubectl] ${text}`));
  const done = new Promise((resolve) => child.on("close", () => out.end(resolve)));
  return { done, stop: () => child.kill() };
}

async function readOrder(namespace, id) {
  const forward = await portForward(namespace);
  try {
    const response = await fetch(`${forward.url}/api/orders/${id}`, { signal: AbortSignal.timeout(10_000) });
    return { status: response.status, order: await response.json() };
  } finally {
    forward.stop();
  }
}

async function placeMarker(namespace, runName) {
  const forward = await portForward(namespace);
  let id;
  try {
    const response = await fetch(`${forward.url}/api/orders`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ customerName: `marker ${runName}`, productId: 3, quantity: 7 }),
      signal: AbortSignal.timeout(10_000),
    });
    ({ id } = await response.json());
    if (response.status !== 201) throw new Error(`placing the marker order returned ${response.status}`);
  } finally {
    forward.stop();
  }
  return (await readOrder(namespace, id)).order;
}

async function doRun(namespace, folder, meta) {
  const save = (file, content) =>
    writeFile(path.join(folder, file), typeof content === "string" ? content : `${JSON.stringify(content, null, 2)}\n`);
  const problems = meta.equipmentProblems;
  const followers = new Map();
  let watching = true;
  let watcher = Promise.resolve();

  try {
    // 1. Fresh install
    log(`Installing the ${copy} copy in ${namespace}`);
    await ensurePassword(namespace);
    const extra = copy === "test" ? ["--set", "app.replicas=null"] : [];
    await installApp({ namespace, tag: meta.imageTag, extra });
    await save("manifest.yaml", await helm(["get", "manifest", RELEASE, "-n", namespace]));
    const deployment = await getJson(["get", "deployment", "sample-app", "-n", namespace]);
    meta.replicasInCluster = deployment.spec.replicas;
    const startPods = (await getJson(["get", "pods", "-n", namespace])).items;
    const appPods = startPods.filter((pod) => labelOf(pod) === "sample-app");
    if (appPods.length !== meta.expectedCopies || !appPods.every(isReady)) {
      throw new Error(`expected ${meta.expectedCopies} ready app pods, found ${appPods.map(nameOf).join(", ")}`);
    }
    const database = startPods.find((pod) => labelOf(pod) === "sample-app-postgres");

    // 2. Marker order
    const marker = await placeMarker(namespace, path.basename(folder));
    await save("marker-before.json", marker);
    log(`Marker order placed, ID ${marker.id}`);

    // 3. Record every change in the pods, four times a second, and follow new app pods' logs.
    const timeline = [];
    let latest = startPods;
    const seen = new Map();
    const look = async () => {
      const { items } = await getJson(["get", "pods", "-n", namespace]);
      const t = Date.now();
      latest = items;
      const current = new Map(
        items.map((pod) => [nameOf(pod), JSON.stringify({
          phase: pod.status.phase, ready: Boolean(isReady(pod)), deleting: Boolean(pod.metadata.deletionTimestamp),
          restarts: pod.status.containerStatuses?.[0]?.restartCount ?? 0,
        })]),
      );
      for (const [pod, state] of current) {
        if (seen.get(pod) !== state) timeline.push({ t, pod, ...JSON.parse(state) });
      }
      for (const pod of seen.keys()) if (!current.has(pod)) timeline.push({ t, pod, gone: true });
      seen.clear();
      for (const [pod, state] of current) seen.set(pod, state);
      for (const pod of items) {
        const started = pod.status.containerStatuses?.[0]?.state?.running;
        if (labelOf(pod) === "sample-app" && started && !followers.has(nameOf(pod))) {
          followers.set(nameOf(pod), followLog(namespace, nameOf(pod), path.join(folder, `app-${nameOf(pod)}.txt`)));
        }
      }
      const others = items.filter((pod) => labelOf(pod) === "sample-app" && nameOf(pod) !== meta.victim);
      if (meta.killSentAt && !meta.readyAgainAt && others.filter(isReady).length >= meta.expectedCopies) {
        meta.readyAgainAt = t;
        log(`All ${meta.expectedCopies} expected copies ready again after ${((t - meta.killSentAt) / 1000).toFixed(1)} s`);
      }
    };
    await look();
    watcher = (async () => {
      while (watching) {
        const next = Date.now() + 250;
        await look().catch((error) => problems.push(`pod check failed: ${error.message}`));
        await sleep(Math.max(0, next - Date.now()));
      }
    })();

    // 4. Load
    const create = (name, data) =>
      kubectl(["create", "-n", namespace, "-f", "-"], {
        input: JSON.stringify({ apiVersion: "v1", kind: "ConfigMap", metadata: { name }, data }),
      });
    await create("k6-script", { "load.js": await readFile(path.join(HERE, "load.js"), "utf8") });
    await create("k6-settings", {
      LOAD_SECONDS: String(loadSeconds), MARKER_ID: String(marker.id), MARKER_NAME: marker.customerName,
    });
    await kubectl(["apply", "-n", namespace, "-f", path.join(HERE, "job.yaml")]);

    let k6Pod;
    for (const deadline = Date.now() + 30_000; !k6Pod; await sleep(100)) {
      if (Date.now() > deadline) throw new Error("the k6 pod did not start within 30 seconds");
      k6Pod = latest.find((pod) => labelOf(pod) === "k6" && pod.status.phase !== "Pending");
    }
    let k6Text = "";
    const k6Log = followLog(namespace, nameOf(k6Pod), path.join(folder, "k6.txt"), (text) => (k6Text += text));
    followers.set("k6", k6Log);
    let firstRequest;
    for (const deadline = Date.now() + 30_000; !firstRequest; await sleep(20)) {
      if (Date.now() > deadline) throw new Error("k6 sent no request within 30 seconds");
      firstRequest = /^REQ (.*)\n/m.exec(k6Text)?.[1];
    }
    meta.loadStartedAt = JSON.parse(firstRequest).start;
    log(`Load running for ${loadSeconds} s`);

    if (failure === "kill") {
      // Always the app pod whose name comes first alphabetically.
      meta.victim = appPods.map(nameOf).sort()[0];
      await sleep(meta.loadStartedAt + killAfterMs - Date.now());
      const sentAt = Date.now();
      const deleting = kubectl(["delete", "pod", meta.victim, "-n", namespace, "--grace-period=0", "--force", "--wait=false"]);
      meta.killSentAt = sentAt;
      await deleting;
      meta.killDoneAt = Date.now();
      log(`Force-deleted ${meta.victim}`);
      const offset = sentAt - meta.loadStartedAt - killAfterMs;
      if (offset > 1000) problems.push(`the pod was deleted ${offset} ms too late`);
    }

    await Promise.race([
      kubectl(["wait", "--for=condition=Complete", "job/k6", "-n", namespace, `--timeout=${loadSeconds + 60}s`]),
      kubectl(["wait", "--for=condition=Failed", "job/k6", "-n", namespace, `--timeout=${loadSeconds + 60}s`]).then(
        () => { throw new Error("the k6 job failed"); },
        () => new Promise(() => {}), // It did not fail. The other wait decides.
      ),
    ]);
    await k6Log.done;
    log("Load finished");

    // k6 counts its own requests, so a lost log line would show up here.
    const lines = k6Text.split("\n").filter((line) => line.startsWith("REQ ")).length;
    const summary = JSON.parse(/^SUMMARY (.*)$/m.exec(k6Text)?.[1] ?? "{}");
    await save("k6-summary.json", summary);
    const counted = summary.metrics?.http_reqs?.values?.count;
    if (counted !== lines) problems.push(`k6 counted ${counted} requests but the log has ${lines}`);

    // 5. Afterwards
    const wait = Date.now() + 60_000; // Slow recovery is a result, so give it time.
    while (failure === "kill" && !meta.readyAgainAt && Date.now() < wait) await sleep(250);
    try {
      const after = await readOrder(namespace, marker.id);
      await save("marker-after.json", after);
      meta.markerSurvived = after.status === 200 && isDeepStrictEqual(after.order, marker);
    } catch (error) {
      meta.markerSurvived = null; // Unknown, which is not the same as lost.
      problems.push(`could not read the marker order back: ${error.message}`);
    }
    log(`Marker order unchanged: ${meta.markerSurvived}`);

    watching = false;
    await watcher;
    const databaseNow = latest.find((pod) => labelOf(pod) === "sample-app-postgres");
    if (databaseNow?.metadata.uid !== database.metadata.uid || databaseNow.status.containerStatuses[0].restartCount > 0) {
      problems.push("the database pod was replaced or restarted");
    }
    await save("pod-timeline.json", timeline);
    await save("events.txt", await kubectl(["get", "events", "-n", namespace, "--sort-by=.lastTimestamp"]));
    await save("database.txt", await kubectl(["logs", "-n", namespace, nameOf(databaseNow)]));

    // Living pods: replace the followed log with a complete copy.
    const alive = latest.filter((pod) => labelOf(pod) === "sample-app").map(nameOf);
    for (const [pod, follower] of followers) if (alive.includes(pod)) follower.stop();
    await Promise.all([...followers.values()].map((f) => Promise.race([f.done, sleep(5000).then(f.stop)])));
    let logs = "";
    meta.appPods = [...followers.keys()].filter((pod) => pod !== "k6");
    for (const pod of meta.appPods) {
      const file = `app-${pod}.txt`;
      if (alive.includes(pod)) await save(file, await kubectl(["logs", "-n", namespace, pod]));
      logs += await readFile(path.join(folder, file), "utf8");
    }
    // Exactly one "Created" is normal: the first start of this fresh install.
    meta.tablesCreated = logs.split("Created new, empty database tables").length - 1;
    meta.dataLossWarnings = logs.split("WARNING: DATA LOSS").length - 1;
    log(`"Created new" lines: ${meta.tablesCreated} (1 is normal), DATA LOSS warnings: ${meta.dataLossWarnings}`);
  } finally {
    watching = false;
    await watcher;
    for (const follower of followers.values()) follower.stop();
  }
}

await main(async () => {
  if (!NAMESPACES[copy] || !["none", "kill"].includes(failure) || (flag && !practice)) {
    throw new Error("Usage: node experiments/phase-1/run.mjs <normal|test> <none|kill> [--practice]");
  }
  await requireCluster();
  const namespace = NAMESPACES[copy];
  const existing = (await getJson(["get", "namespaces"])).items.map(nameOf);
  const leftover = Object.values(NAMESPACES).filter((name) => existing.includes(name));
  if (leftover.length > 0) throw new Error(`${leftover.join(", ")} already exists. Only one copy may run at a time.`);

  // Test the same image as the deployed sample app. This only reads that deployment.
  const deployed = await getJson(["get", "deployment", "sample-app", "-n", NAMESPACE]);
  const imageTag = deployed.spec.template.spec.containers[0].image.split(":").pop();
  const k6Image = parse(await readFile(path.join(HERE, "job.yaml"), "utf8")).spec.template.spec.containers[0].image;
  await ensureInDocker(k6Image, "k6", "experiments/phase-1/job.yaml");
  await loadImage(k6Image);

  const folder = await newResultsFolder();
  const meta = {
    copy, failure, practice, namespace, imageTag, k6Image, loadSeconds, expectedCopies: COPIES[copy], equipmentProblems: [],
  };
  // On Ctrl+C, stop the run but still save and clean up.
  const interrupted = new Promise((_, reject) => {
    for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => reject(new Error(`stopped by ${signal}`)));
  });
  interrupted.catch(() => {});

  await kubectl(["create", "namespace", namespace]);
  try {
    await Promise.race([doRun(namespace, folder, meta), interrupted]);
  } catch (error) {
    meta.equipmentProblems.push(error.message);
    process.exitCode = 1;
  } finally {
    await writeFile(path.join(folder, "run.json"), `${JSON.stringify(meta, null, 2)}\n`);
    log(`Deleting ${namespace}`);
    await kubectl(["delete", "namespace", namespace, "--wait=true", "--timeout=120s"]);
  }
  console.log(`Results: ${path.relative(process.cwd(), folder)}`);
  console.log(meta.equipmentProblems.length ? `INVALID RUN:\n  ${meta.equipmentProblems.join("\n  ")}` : "Equipment worked: valid run");
  // After an interruption, unfinished waits could keep the program alive.
  process.exit();
});
