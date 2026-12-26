// Does one run: install, load, failure, measurements, cleanup.
import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { CONTEXT, RELEASE, ROOT, ensurePassword, getJson, helm, installApp, kubectl, portForward } from "../../scripts/lib.mjs";
import { proveInstalled, removalArgs } from "./chart.ts";
import { createNamespace, deleteNamespace, saveJson } from "./cleanup.ts";
import { RUNNER, type Setting } from "./config.ts";
import { judgeAll, readCounters, readLaptop, situations, watchConnections, type Counters, type PodChange, type Situation, type Usage } from "./evidence.ts";
import {
  BEAT_MS, FAILURE_AFTER_MS, causeFailure, crashProblems, crashProof, findVictim, freezeProblems, freezeProof, loadSeconds, lookAtFrozen,
  readyMoment, stallDatabase, stallProblems, usualReadyMoment, type CrashProof, type Failure, type FreezeProof, type FrozenSample, type Stall, type Victim,
} from "./failures.ts";
import { measure, noise, parseRequests, type Metrics } from "./measure.ts";
import { report, type Step } from "./progress.ts";

const LOAD_SCRIPT = path.join(RUNNER, "load.js");
export const LOAD_JOB = path.join(ROOT, "experiments", "phase-1", "job.yaml");
const MAX_MOMENT_ERROR_MS = 50;
const RUN_TIMEOUT_MS = 8 * 60_000;

export interface RunRecord {
  id: string;
  batch: string;
  position: number;
  /** The removed setting, or null for a normal copy. */
  setting: string | null;
  failure: Failure;
  status: "running" | "valid" | "invalid" | "failed";
  reasons: string[];
  namespace: string;
  imageTag: string;
  /** Checksum of the runner, load test, chart, config and images. */
  inputs: string;
  /** True for a second attempt after a run that was not valid. */
  repeat: boolean;
  /** Only in a verdict experiment. */
  round?: number | null;
  /** 1 for the first try of this place in the plan. */
  attempt?: number;
  /** Stopped by Ctrl+C or killed. It is done again and is not a repeat. */
  interrupted?: boolean;
  /** Milliseconds after a whole number of beats, counted from victimReadyAt. */
  plannedMomentMs?: number | null;
  actualMomentMs?: number | null;
  /** Where the counting starts: the victim became ready, or, without a victim, the load started. */
  victimReadyAt?: number | null;
  /** How busy the laptop was. Empty when it was quiet. */
  noisy?: string[];
  situations?: Record<string, Situation> | null;
  /** After a gentle removal, a few hundredths of a second decide between an outage and none. */
  timingSensitive: boolean;
  startedAt: string;
  finishedAt: string | null;
  expectedCopies: number;
  loadStartedAt: number | null;
  failureAt: number | null;
  victim: Victim | null;
  /** The end of the deleted or killed copy's log: did it shut down cleanly? */
  victimShutDownCleanly: boolean | null;
  crash: CrashProof | null;
  readyAgainSeconds: number | null;
  loadSeconds?: number;
  /** Were all expected copies ready at the end of the load? Not stored before Phase 3B. */
  recovered?: boolean | null;
  freeze?: FreezeProof | null;
  stall?: Stall | null;
  markerSurvived: boolean | null;
  tablesCreated: number | null;
  dataLossWarnings: number | null;
  metrics: Metrics | null;
  usage: Record<string, Usage> | null;
}

export interface RunInput {
  batch: string;
  position: number;
  setting: Setting | null;
  failure: Failure;
  settings: Setting[];
  normalFields: Map<string, unknown>;
  imageTag: string;
  inputs: string;
  repeat: boolean;
  attempt: number;
  round: number | null;
  /** The failure's place in the beat, or null for "30 seconds after the start". */
  momentMs: number | null;
}

const log = (text: string, step: Step) => {
  console.log(`  ${new Date().toTimeString().slice(0, 8)}  ${text}`);
  report({ step });
};
const nameOf = (pod: any): string => pod.metadata.name;
const isApp = (pod: any) => pod.metadata.labels["app.kubernetes.io/name"] === "sample-app";
const isDatabase = (pod: any) => pod.metadata.labels["app.kubernetes.io/name"] === "sample-app-postgres";
const isK6 = (pod: any) => pod.metadata.labels["app.kubernetes.io/name"] === "k6";
const containerOf = (pod: any) => pod.status.containerStatuses?.[0];
const restartsOf = (pod: any): number => containerOf(pod)?.restartCount ?? 0;
const isRunning = (pod: any) => Boolean(containerOf(pod)?.state?.running);
const isReady = (pod: any) =>
  isRunning(pod) && !pod.metadata.deletionTimestamp &&
  Boolean(pod.status.conditions?.some((c: any) => c.type === "Ready" && c.status === "True"));

/** Saves a container's log while it is written, because a deleted pod's log is lost. */
function followLog(namespace: string, pod: string, file: string, onText?: (text: string) => void) {
  const child = spawn("kubectl", ["--context", CONTEXT, "logs", "-f", "-n", namespace, pod], { stdio: ["ignore", "pipe", "ignore"] });
  const out = createWriteStream(file);
  child.stdout.setEncoding("utf8").on("data", (text) => {
    out.write(text);
    onText?.(text);
  });
  child.on("error", () => {});
  const done = new Promise<void>((resolve) => child.on("close", () => out.end(() => resolve())));
  return { done, stop: () => child.kill() };
}

/** Asks one pod directly. kubectl may otherwise choose a frozen one. */
async function request(namespace: string, pod: string, route: string): Promise<{ status: number; body: any }> {
  const forward: any = await portForward(namespace, `pod/${pod}`, 8080);
  try {
    const response = await fetch(`${forward.url}${route}`, { signal: AbortSignal.timeout(10_000) });
    return { status: response.status, body: await response.json() };
  } finally {
    forward.stop();
  }
}

async function perform(input: RunInput, folder: string, record: RunRecord, signal: AbortSignal): Promise<void> {
  const { namespace } = record;
  const { setting, failure } = input;
  const save = (file: string, content: string) => writeFile(path.join(folder, file), content);
  const pause = (ms: number) => sleep(Math.max(0, ms), undefined, { signal });
  const problem = (text: string) => {
    if (!record.reasons.includes(text)) record.reasons.push(text);
  };
  const stops: (() => void)[] = [];
  const LOAD_SECONDS = loadSeconds(failure, input.settings);
  record.loadSeconds = LOAD_SECONDS;

  try {
    // 1. Fresh install, and proof of what was installed
    log(`Installing in ${namespace}`, "install");
    await ensurePassword(namespace);
    await installApp({ namespace, tag: input.imageTag, extra: removalArgs(setting) as never[] });
    const manifest = await helm(["get", "manifest", RELEASE, "-n", namespace]);
    await save("manifest.yaml", manifest);
    proveInstalled(manifest, input.normalFields, setting);

    // Without a readiness probe, Kubernetes calls a copy ready before it can work.
    // So ask every copy directly.
    let pods: any[] = [];
    for (const deadline = Date.now() + 60_000; ; await pause(500)) {
      pods = (await getJson(["get", "pods", "-n", namespace])).items;
      const apps = pods.filter(isApp);
      const answers = await Promise.all(
        apps.map((pod) =>
          kubectl(["get", "--raw", `/api/v1/namespaces/${namespace}/pods/${nameOf(pod)}:8080/proxy/readyz`]).then(() => true, () => false),
        ),
      );
      if (apps.length === record.expectedCopies && apps.every(isReady) && answers.every(Boolean)) break;
      if (Date.now() > deadline) throw new Error(`the app did not become ready: ${answers.filter(Boolean).length} of ${record.expectedCopies} copies answer`);
    }
    const database = pods.find(isDatabase);
    const startApps = pods.filter(isApp);

    // 2. Marker order. It is written straight into this copy's own database, because the
    // app itself may refuse new orders. It is read back through the app, like a user would.
    const customer = `marker ${record.id}`;
    if (!/^[\w /-]+$/.test(customer)) throw new Error(`unsafe marker name: ${customer}`);
    const markerId = Number((await kubectl(["exec", "-n", namespace, "deployment/sample-app-postgres", "--", "psql", "-U", "shop", "-d", "shop",
      "-qAtc", `INSERT INTO orders (customer_name, product_id, quantity) VALUES ('${customer}', 3, 7) RETURNING id`])).trim());
    const placed = await request(namespace, nameOf(startApps[0]), `/api/orders/${markerId}`);
    if (placed.status !== 200 || placed.body.customerName !== customer) throw new Error(`reading the marker order returned ${placed.status}`);
    const marker = placed.body;
    await save("marker-before.json", `${JSON.stringify(marker, null, 2)}\n`);

    // 3. Watch the pods (4 times a second), logs, kernel counters and laptop (once a second)
    let watching = true;
    stops.push(() => (watching = false));
    const timeline: PodChange[] = [];
    const seen = new Map<string, string>();
    const containers = new Map<string, number>(); // container ID -> when first seen
    const logFiles = new Map<string, ReturnType<typeof followLog>>();
    let readyAgainAt: number | null = null;
    let leftServiceAt: number | null = null;
    const readiness: { t: number; all: boolean }[] = [];
    const frozen: FrozenSample[] = [];
    // A victim counts again only after its restart. After a deletion it never returns.
    const isGood = (pod: any) => isApp(pod) && isReady(pod) && (nameOf(pod) !== record.victim?.pod || restartsOf(pod) > 0);

    const look = async () => {
      const all: any[] = (await getJson(["get", "pods,endpointslices", "-n", namespace])).items;
      const items = all.filter((item) => item.kind === "Pod");
      const serving = new Map<string, boolean>(all
        .filter((item) => item.kind === "EndpointSlice" && item.metadata.labels?.["kubernetes.io/service-name"] === "sample-app")
        .flatMap((slice) => (slice.endpoints ?? []).map((e: any) => [e.targetRef?.name, e.conditions?.ready === true] as const)));
      const t = Date.now();
      pods = items;
      for (const pod of items) {
        const change = {
          app: isApp(pod), running: isRunning(pod), ready: isReady(pod),
          deleting: Boolean(pod.metadata.deletionTimestamp), restarts: restartsOf(pod), inService: isApp(pod) ? serving.get(nameOf(pod)) ?? false : null,
        };
        if (failure === "freeze" && record.failureAt && !leftServiceAt && nameOf(pod) === record.victim!.pod && change.running && change.restarts === 0 && !change.inService) leftServiceAt = t;
        const text = JSON.stringify(change);
        if (seen.get(nameOf(pod)) !== text) timeline.push({ t, pod: nameOf(pod), ...change });
        seen.set(nameOf(pod), text);
        if (!isApp(pod) || !isRunning(pod)) continue;
        const id = String(containerOf(pod).containerID).replace("containerd://", "");
        if (!containers.has(id)) containers.set(id, t);
        const file = `app-${nameOf(pod)}-start${restartsOf(pod)}.txt`;
        if (!logFiles.has(file)) logFiles.set(file, followLog(namespace, nameOf(pod), path.join(folder, file)));
      }
      for (const pod of [...seen.keys()]) {
        if (items.some((item) => nameOf(item) === pod)) continue;
        timeline.push({ t, pod, app: startApps.some((a) => nameOf(a) === pod), gone: true });
        seen.delete(pod);
      }
      const allGood = items.filter(isGood).length >= record.expectedCopies;
      readiness.push({ t, all: allGood });
      if (record.failureAt && !readyAgainAt && allGood) readyAgainAt = t;
    };
    const every = async (ms: number, what: string, work: () => Promise<void>) => {
      while (watching && !signal.aborted) {
        const next = Date.now() + ms;
        await work().catch((error) => watching && !signal.aborted && problem(`${what} failed: ${error.message}`));
        await sleep(Math.max(0, next - Date.now()));
      }
    };
    const countersLast = new Map<string, Counters>();
    const laptop: string[] = [];
    const readAll = async () => {
      for (const [id, counters] of await readCounters([...containers.keys()])) countersLast.set(id, counters);
    };
    await look();
    await readAll();
    const connections = watchConnections(namespace, path.join(folder, "connections.txt"));
    stops.push(connections.stop, () => logFiles.forEach((follower) => follower.stop()));
    const watchers = [
      every(250, "watching the pods", look),
      every(1000, "reading kernel counters", readAll),
      every(1000, "reading the laptop's load", async () => void laptop.push(JSON.stringify(await readLaptop()))),
    ];

    // 4. Load
    const configMap = (name: string, data: Record<string, string>) =>
      kubectl(["create", "-n", namespace, "-f", "-"], {
        input: JSON.stringify({ apiVersion: "v1", kind: "ConfigMap", metadata: { name }, data }),
      });
    await configMap("k6-script", { "load.js": await readFile(LOAD_SCRIPT, "utf8") });
    await configMap("k6-settings", {
      LOAD_SECONDS: String(LOAD_SECONDS), MARKER_ID: String(marker.id), MARKER_NAME: marker.customerName,
    });
    // Look the victim up before the load, so the failure itself is quick.
    const victimPod = startApps.toSorted((a, b) => (nameOf(a) < nameOf(b) ? -1 : 1))[0];
    const victim = failure === "none" || failure === "stall" ? null : await findVictim(namespace, victimPod);
    await kubectl(["apply", "-n", namespace, "-f", LOAD_JOB]);

    const waitFor = async <T>(what: string, ms: number, find: () => T | undefined): Promise<T> => {
      for (const deadline = Date.now() + ms; ; await pause(20)) {
        const found = find();
        if (found !== undefined) return found;
        if (Date.now() > deadline) throw new Error(`${what} within ${ms / 1000} seconds`);
      }
    };
    const k6Pod = await waitFor("the load test did not start", 30_000, () => pods.find((p) => isK6(p) && p.status.phase !== "Pending"));
    let k6Text = "";
    const k6Log = followLog(namespace, nameOf(k6Pod), path.join(folder, "k6.txt"), (text) => (k6Text += text));
    stops.push(k6Log.stop);
    const first = await waitFor("the load test sent no request", 30_000, () => /^REQ (.*)\n/m.exec(k6Text)?.[1]);
    const loadStart: number = JSON.parse(first).start;
    record.loadStartedAt = loadStart;
    const countersBefore = new Map(countersLast);
    // The second clock stands still while the laptop sleeps, so a difference reveals it.
    const clocks = () => Date.now() - performance.now();
    const clocksBefore = clocks();
    log(`Load running for ${LOAD_SECONDS} s`, "load");

    if (failure !== "none") {
      let target = loadStart + FAILURE_AFTER_MS;
      const noReadiness = failure === "freeze" && setting?.kind === "readinessProbe";
      const countedFrom = !victim ? loadStart : noReadiness ? await usualReadyMoment(victim.uid) : await readyMoment(victim.uid);
      record.victimReadyAt = countedFrom;
      if (input.momentMs !== null) {
        const [first, beat] = [countedFrom + input.momentMs, BEAT_MS[failure]];
        target = first + Math.ceil((target - first) / beat) * beat;
      }
      let at: number;
      if (victim) {
        record.victim = victim;
        at = await causeFailure(failure, namespace, victim, target, signal);
        if (!(at > 0)) throw new Error("the app process was not found at the moment of the failure");
      } else {
        record.stall = await stallDatabase(namespace, target, signal);
        stallProblems(record.stall).forEach(problem);
        at = record.stall.lockedAt;
      }
      record.failureAt = at;
      if (input.momentMs !== null) record.actualMomentMs = input.momentMs + at - target;
      if (failure === "freeze") {
        await sleep(200); // All its threads need a moment to stop.
        watchers.push(every(1000, "looking at the frozen process", async () => {
          if (frozen.at(-1)?.state !== "gone") frozen.push(await lookAtFrozen(victim!));
        }));
      }
      log({ crash: `Killed the app process in ${victim?.pod}`, gentle: `Force-deleted ${victim?.pod}`, freeze: `Froze the app process in ${victim?.pod}`, stall: "Locked the orders table, and the lock has ended" }[failure], "failure");
      if (Math.abs(at - target) > MAX_MOMENT_ERROR_MS) problem(`the failure came ${at - target} ms away from its planned moment`);
    }
    await waitFor("the load test did not finish", (LOAD_SECONDS + 60) * 1000, () => {
      const pod = pods.find(isK6);
      if (!pod) throw new Error("the load test's pod disappeared");
      if (pod.status.phase === "Failed") throw new Error("the load test failed");
      return pod.status.phase === "Succeeded" ? true : undefined;
    });
    const loadEnd = loadStart + LOAD_SECONDS * 1000;
    if (Math.abs(clocks() - clocksBefore) > 1000) problem("the laptop slept or its clock jumped during the load");
    await Promise.race([k6Log.done, pause(10_000)]);

    // 5. Afterwards
    const atEnd = readiness.findLast((r) => r.t <= loadEnd);
    record.recovered = atEnd?.all ?? null;
    if (victim) {
      // In a freeze the load is already long enough, and without a liveness probe waiting would never help.
      // Slow recovery is a result, not an error, so give it time.
      for (const deadline = Date.now() + (failure === "freeze" ? 0 : 60_000); !readyAgainAt && Date.now() < deadline; ) await pause(250);
      record.readyAgainSeconds = readyAgainAt ? (readyAgainAt - record.failureAt!) / 1000 : null;
    }
    try {
      const healthy = pods.find(isGood);
      if (!healthy) throw new Error("no copy is ready");
      const after = await request(namespace, nameOf(healthy), `/api/orders/${marker.id}`);
      await save("marker-after.json", `${JSON.stringify(after, null, 2)}\n`);
      if (after.status === 200) record.markerSurvived = isDeepStrictEqual(after.body, marker);
      else if (after.status === 404) record.markerSurvived = false;
      else throw new Error(`the app answered ${after.status}`);
    } catch (error) {
      problem(`the marker order could not be read back: ${(error as Error).message}`); // Unknown is not "lost".
    }
    await readAll();
    watching = false;
    await Promise.all(watchers);
    connections.stop();
    await look();

    const databaseNow = pods.find(isDatabase);
    if (databaseNow?.metadata.uid !== database.metadata.uid || restartsOf(databaseNow) > 0) problem("the database pod was replaced or restarted");
    const events = await kubectl(["get", "events", "-n", namespace, "--sort-by=.lastTimestamp"]);
    await Promise.all([
      save("events.txt", events),
      save("pod-timeline.json", `${JSON.stringify(timeline, null, 1)}\n`),
      save("laptop.jsonl", `${laptop.join("\n")}\n`),
      save("counters.json", `${JSON.stringify({ before: Object.fromEntries(countersBefore), last: Object.fromEntries(countersLast) }, null, 1)}\n`),
      kubectl(["logs", "-n", namespace, nameOf(databaseNow)]).then((text) => save("database.txt", text)),
    ]);

    // Stop following, then replace the logs of living containers with complete copies.
    logFiles.forEach((follower) => follower.stop());
    await Promise.all([...logFiles.values()].map((f) => f.done));
    const logs = new Map<string, string>();
    for (const file of logFiles.keys()) logs.set(file, await readFile(path.join(folder, file), "utf8"));
    for (const pod of pods.filter(isApp)) {
      for (const [start, args] of [[restartsOf(pod), []], [restartsOf(pod) - 1, ["--previous"]]] as const) {
        if (start < 0) continue;
        const text = await kubectl(["logs", "-n", namespace, nameOf(pod), ...args]).catch(() => null);
        if (text === null) continue;
        const file = `app-${nameOf(pod)}-start${start}.txt`;
        logs.set(file, text);
        await save(file, text);
      }
    }
    const appLogs = [...logs.values()].join("");
    // One "Created" is normal: the first start of this fresh install.
    record.tablesCreated = appLogs.split("Created new, empty database tables").length - 1;
    record.dataLossWarnings = appLogs.split("WARNING: DATA LOSS").length - 1;

    const summary = /^SUMMARY (.*)$/m.exec(k6Text)?.[1];
    const k6 = JSON.parse(summary ?? "{}");
    await save("k6-summary.json", `${JSON.stringify(k6, null, 2)}\n`);
    const requests = parseRequests(k6Text);
    // k6 counts its own requests, so a lost log line shows up here.
    const counted = k6.metrics?.http_reqs?.values?.count;
    if (counted !== requests.length) problem(`k6 counted ${counted} requests but the log has ${requests.length}`);
    record.metrics = measure(requests, k6.metrics?.dropped_iterations?.values?.count ?? 0, record.failureAt);

    if (victim) {
      const victimLog = logs.get(`app-${victim.pod}-start0.txt`) ?? "";
      record.victimShutDownCleanly = victimLog.includes("Shutdown complete");
      const now = pods.find((pod) => nameOf(pod) === victim.pod);
      if (failure === "freeze") {
        await save("frozen.json", `${JSON.stringify(frozen, null, 1)}\n`);
        record.freeze = freezeProof(frozen, record.failureAt!, now, victim, leftServiceAt);
        freezeProblems(frozen).forEach(problem);
        if (!now) problem("the frozen pod was replaced");
      } else if (failure === "crash") {
        record.crash = crashProof(now, victim, victimLog);
        crashProblems(record.crash).forEach(problem);
      } else if (now) problem("the deleted pod still exists");
    }
    const evidence = {
      loadStart, loadEnd, requests, countersBefore, countersLast, containers: [...containers.keys()],
      connections: connections.text(), timeline, events, copyLost: failure === "gentle" || failure === "crash", appLogs,
      frozen: failure === "freeze" ? { pod: victim!.pod, leftServiceAt } : null, stall: record.stall ?? null,
    };
    record.usage = judgeAll(input.settings, setting, evidence);
    record.situations = situations(input.settings, setting, evidence);
    record.noisy = noise(laptop.map((line) => JSON.parse(line)), loadStart, loadEnd);
  } finally {
    stops.forEach((stop) => stop());
  }
}

/** Does one run and always deletes its namespace. Problems are recorded, not thrown. */
export async function doRun(input: RunInput, batchFolder: string, stop: AbortSignal): Promise<RunRecord> {
  const place = String(input.position).padStart(2, "0");
  const suffix = input.attempt > 1 ? `-try${input.attempt}` : "";
  const name = `${place}-${input.failure}-${input.setting?.name ?? "normal"}${suffix}`;
  const folder = path.join(batchFolder, name);
  const replicas = Number(input.settings.find((s) => s.kind === "replicas")?.value ?? input.normalFields.get("Deployment/sample-app.spec.replicas"));
  const record: RunRecord = {
    id: `${input.batch}/${name}`, batch: input.batch, position: input.position, setting: input.setting?.name ?? null,
    failure: input.failure, status: "running", reasons: [],
    namespace: `configjury-run-${input.batch.toLowerCase()}-${place}${suffix}`,
    imageTag: input.imageTag, inputs: input.inputs, repeat: input.repeat, round: input.round, attempt: input.attempt,
    interrupted: false, plannedMomentMs: input.failure === "none" ? null : input.momentMs, actualMomentMs: null, victimReadyAt: null, noisy: [], situations: null,
    timingSensitive: input.failure === "gentle",
    startedAt: new Date().toISOString(), finishedAt: null,
    expectedCopies: input.setting?.kind === "replicas" ? 1 : replicas, // Kubernetes uses 1 when the field is missing.
    loadStartedAt: null, failureAt: null, victim: null, victimShutDownCleanly: null, crash: null, readyAgainSeconds: null, recovered: null, freeze: null, stall: null,
    markerSurvived: null, tablesCreated: null, dataLossWarnings: null, metrics: null, usage: null,
  };
  await mkdir(folder, { recursive: true });
  const file = path.join(folder, "run.json");
  await saveJson(file, record); // Says "running", so a killed runner can be recognised later.

  const signal = AbortSignal.any([stop, AbortSignal.timeout(RUN_TIMEOUT_MS)]);
  const stopped = new Promise<never>((_, reject) => {
    const give = () => reject(stop.aborted ? stop.reason : new Error(`the run took longer than ${RUN_TIMEOUT_MS / 60_000} minutes`));
    if (signal.aborted) give();
    signal.addEventListener("abort", give, { once: true });
  });
  stopped.catch(() => {});

  let work: Promise<void> = Promise.resolve();
  try {
    await createNamespace(record.namespace, input.batch);
    signal.throwIfAborted();
    work = perform(input, folder, record, signal);
    await Promise.race([work, stopped]);
    record.status = record.reasons.length > 0 ? "invalid" : "valid";
  } catch (error) {
    // Ctrl+C also stops helper programs. Wait a moment, to report the real reason.
    await sleep(200);
    const cause = signal.aborted ? await stopped.catch((reason) => reason) : error;
    record.status = "failed";
    record.interrupted = stop.aborted;
    record.reasons.push((cause as Error).message);
  }
  log(`Deleting ${record.namespace}`, "cleanup");
  try {
    await deleteNamespace(record.namespace);
  } catch (error) {
    record.reasons.push(`the namespace could not be deleted: ${(error as Error).message}`);
    if (record.status === "valid") record.status = "invalid";
  }
  // Interrupted work ends by itself once its namespace is gone. Do not let it run on into the next run.
  await Promise.race([work.catch(() => {}), sleep(15_000)]);
  record.finishedAt = new Date().toISOString();
  await saveJson(file, record);
  return record;
}
