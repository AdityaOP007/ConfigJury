// "pnpm run app check": proves that an app can be tested, before any test may start.
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { CONTEXT, ensureInDocker, getJson, kubectl, loadImage, requireCluster, run } from "../../scripts/lib.mjs";
import { installCopy, readFacts, type Facts } from "./chart.ts";
import { createNamespace, deleteNamespace, saveJson } from "./cleanup.ts";
import { RUNNER, type Setting } from "./config.ts";
import { createSecrets } from "./app.ts";
import { containerStart, readyMoment } from "./failures.ts";
import { blockInternet, closeFirewall, openFirewall } from "./network.ts";
import { checksumOf, imageFiles, loadProject, missingValues, projectFiles, type Project } from "./project.ts";
import { LOAD_JOB, doRun, type RunRecord } from "./run.ts";
import { withSession } from "./session.ts";

/** What a passed check found out. Tests need it, so it is kept, but not in Git: it is about this computer. */
export interface Checked {
  project: string;
  passedAt: string;
  /** Of the project's files, the chart and the image. Another one means: check again. */
  checksum: string;
  imageTag: string;
  /** Usual time from a container's start until the app is ready. */
  readyMs: number;
  /** What a run needs besides its load. */
  extraSeconds: number;
  /** The proof that the internet is blocked. */
  internet: string;
  /** Of the files that the Dockerfile copies. A change means another image. Missing in checks from before Phase 5B. */
  sources?: string | null;
  /** Loaded with the saved results. It says which image was tested, but proves nothing about this computer. */
  elsewhere?: true;
}

const CHECKS = process.env.CONFIGJURY_CHECKS ?? path.join(RUNNER, "checks");
export const readCheck = async (name: string): Promise<Checked | null> =>
  readFile(path.join(CHECKS, `${name}.json`), "utf8").then((text) => JSON.parse(text) as Checked, () => null);

/** Builds or downloads the app's image. An image that did not change keeps its name. */
export async function prepareImage({ image }: Project): Promise<string> {
  if ("pull" in image) {
    const has = async () => (await run("docker", ["image", "inspect", image.pull, "--format", "{{json .RepoDigests}}"]).catch(() => "")).includes(image.digest);
    if (!(await has())) {
      const repository = image.pull.slice(0, image.pull.lastIndexOf(":"));
      await run("docker", ["pull", `${repository}@${image.digest}`], { show: true });
      await run("docker", ["tag", `${repository}@${image.digest}`, image.pull]);
      if (!(await has())) throw new Error(`the image ${image.pull} does not have the checksum ${image.digest}`);
    }
    return image.pull.slice(image.pull.lastIndexOf(":") + 1);
  }
  await run("docker", ["build", "--provenance=false", ...(image.dockerfile ? ["-f", image.dockerfile] : []), "-t", `${image.name}:latest`, image.build]);
  const tag = (await run("docker", ["image", "inspect", `${image.name}:latest`, "--format", "{{.Id}}"])).trim().replace("sha256:", "").slice(0, 12);
  await run("docker", ["tag", `${image.name}:latest`, `${image.name}:${tag}`]);
  return tag;
}
export const imageOf = ({ image }: Project, tag: string) => ("pull" in image ? image.pull : `${image.name}:${tag}`);

export const checksumFor = async (project: Project, imageTag: string) => checksumOf({ files: await projectFiles(project), imageTag });

export const sourcesOf = async (project: Project): Promise<string | null> => imageFiles(project).then((files) => files && checksumOf(files));

export interface Ready { project: Project; facts: Facts; imageTag: string; checked: Checked }

/** Everything a test needs. It starts only after a passed check of exactly these files. */
export async function ready(name: string): Promise<Ready> {
  await requireCluster();
  const project = await loadProject(name);
  const checked = await readCheck(name);
  const again = `Run: pnpm run app check ${name}`;
  if (!checked || checked.elsewhere) throw new Error(`${name} has not been checked on this computer yet. ${again}`);
  const missing = missingValues(project);
  if (missing.length > 0) throw new Error(`${name} needs test values for ${missing.join(", ")}. Set them in the environment, or in projects/${name}/.env`);
  const [facts, imageTag] = [await readFacts(project), await prepareImage(project)];
  if ((await checksumFor(project, imageTag)) !== checked.checksum) throw new Error(`The files or the image of ${name} changed since its check. ${again}`);
  console.log(`Config check: ${facts.settings.length} settings of ${project.title} match the chart, and removing each one changes nothing else.`);
  return { project, facts, imageTag, checked };
}

/** Tries to reach the internet from a pod, again and again from its first moment. */
async function tryInternet(withRules: boolean): Promise<string[]> {
  const namespace = `configjury-run-internet-${withRules ? "with" : "without"}-rules`;
  await createNamespace(namespace, "check");
  try {
    if (withRules) await blockInternet(namespace);
    const image = /image: (\S+)/.exec(await readFile(LOAD_JOB, "utf8"))![1];
    const script = "for i in 1 2 3 4 5 6 7 8 9 10 11 12; do nc -z -w 1 1.1.1.1 443 && echo open || echo blocked; sleep 0.25; done";
    await kubectl(["create", "-n", namespace, "-f", "-"], { input: JSON.stringify({
      apiVersion: "v1", kind: "Pod", metadata: { name: "try" },
      spec: { restartPolicy: "Never", automountServiceAccountToken: false, containers: [{ name: "try", image, imagePullPolicy: "IfNotPresent", command: ["sh", "-c", script] }] },
    }) });
    await kubectl(["wait", "-n", namespace, "pod/try", "--for=jsonpath={.status.phase}=Succeeded", "--timeout=60s"]);
    return (await kubectl(["logs", "-n", namespace, "try"])).trim().split("\n");
  } finally {
    await deleteNamespace(namespace);
  }
}

/** Proves that the block works: without it the internet must answer, otherwise the test would prove nothing. */
export async function proveNoInternet(): Promise<string> {
  await openFirewall();
  const without = await tryInternet(false);
  await closeFirewall();
  const withBlock = await tryInternet(true);
  const count = (list: string[], what: string) => list.filter((l) => l === what).length;
  if (count(withBlock, "blocked") !== withBlock.length || withBlock.length === 0) throw new Error(`the block does not work: ${count(withBlock, "open")} of ${withBlock.length} tries reached the internet`);
  if (count(without, "open") === 0) throw new Error("this computer has no internet at the moment, so nothing shows whether the block works. Connect it, and check again");
  return `without the block ${count(without, "open")} of ${without.length} tries reached the internet, with it ${count(withBlock, "open")} of ${withBlock.length}`;
}

const median = (list: number[]) => list.toSorted((a, b) => a - b)[Math.floor(list.length / 2)]!;

/** Installs one copy, waits until it is ready, and deletes it. Returns how long each of its pods needed. */
async function tryCopy(project: Project, facts: Facts, setting: Setting | null, imageTag: string, name: string): Promise<{ readyMs: number[]; restarts: number; seconds: number }> {
  const namespace = `configjury-run-check-${name}`;
  const started = Date.now();
  await createNamespace(namespace, "check");
  try {
    await blockInternet(namespace);
    await createSecrets(project, namespace);
    try {
      await installCopy(project, setting, namespace, imageTag);
    } catch (error) {
      const pods = await kubectl(["get", "pods", "-n", namespace]).catch(() => "");
      const events = (await kubectl(["get", "events", "-n", namespace, "--field-selector=type=Warning", "-o", "jsonpath={range .items[*]}{.involvedObject.name}: {.message}{\"\\n\"}{end}"]).catch(() => "")).split("\n").slice(-6).join("\n");
      throw new Error(`${(error as Error).message}\n${pods}\n${events}`);
    }
    await sleep(1000);
    const selector = Object.entries(facts.labels).map(([k, v]) => `${k}=${v}`).join(",");
    const pods: any[] = (await getJson(["get", "pods", "-n", namespace, "-l", selector])).items;
    const statuses = pods.map((p) => p.status.containerStatuses.find((c: any) => c.name === facts.container));
    const readyMs = setting?.kind === "readinessProbe" || !facts.readiness ? [] : await Promise.all(pods.map(async (p, i) =>
      (await readyMoment(p.metadata.uid)) - (await containerStart(String(statuses[i].containerID).replace("containerd://", "")))));
    return { readyMs, restarts: statuses.reduce((sum, s) => sum + s.restartCount, 0), seconds: (Date.now() - started) / 1000 };
  } finally {
    await deleteNamespace(namespace);
  }
}

export async function check(name: string): Promise<void> {
  const step = (text: string) => console.log(`\n${text}`);
  const ok = (text: string) => console.log(`  OK  ${text}`);
  await requireCluster();
  const project = await loadProject(name);
  step(`Checking ${project.title}. Only the cluster ${CONTEXT} is used.`);
  const facts = await readFacts(project);
  ok(`configjury.yaml is valid, and the chart asks for nothing that is not allowed`);
  ok(`the chart starts ${facts.copies} copies of ${project.app.deployment}`);
  for (const s of facts.settings) ok(`${s.name}: only ${s.target.replace(/^Deployment\/[^.]+\.spec\./, "").replace("template.spec.containers", "container")} disappears from the final YAML${s.failures.length ? "" : " (not tested: no failure suits it)"}`);
  const missing = missingValues(project);
  if (missing.length > 0) throw new Error(`These test values are missing: ${missing.join(", ")}. Set them in the environment, or in projects/${name}/.env (ignored by Git).\nUse invented values for tests only, never real ones.`);

  const failed: string[] = [];
  let stopped = false;
  await withSession(async ({ signal }) => {
    signal.addEventListener("abort", () => (stopped = true));
    step("The internet block");
    const internet = await proveNoInternet();
    ok(internet);

    step("The image");
    const imageTag = await prepareImage(project);
    await loadImage(imageOf(project, imageTag));
    for (const image of facts.otherImages) {
      await ensureInDocker(image, "", `projects/${name}`);
      await loadImage(image);
    }
    ok(imageOf(project, imageTag));

    step("Installing the normal copy, and one copy without each line");
    const readyMs: number[] = [];
    let restarts = 0;
    for (const [i, setting] of [null, ...facts.settings.filter((s) => s.failures.length > 0)].entries()) {
      signal.throwIfAborted();
      const label = setting ? `without ${setting.name}` : "normal";
      try {
        const copy = await tryCopy(project, facts, setting, imageTag, String(i));
        readyMs.push(...copy.readyMs);
        restarts += copy.restarts;
        ok(`${label}: installed and ready in ${copy.seconds.toFixed(0)} s, then deleted${copy.restarts ? `. NOTE: its copies restarted ${copy.restarts} times while starting` : ""}`);
      } catch (error) {
        failed.push(`${label}: ${(error as Error).message}`);
        console.log(`  FAILED  ${failed.at(-1)}`);
        if (!setting) return; // Without a normal copy, nothing else can work.
      }
    }
    if (restarts > 0) console.log("  NOTE  The app sometimes crashes while it starts. Kubernetes starts it again, but this can make its results unsteady.");
    const usual = readyMs.length > 0 ? median(readyMs) : 0;
    ok(`a copy is usually ready ${(usual / 1000).toFixed(1)} s after its container's start (${readyMs.length} measured)`);

    step("Normal traffic for 90 seconds, without any failure");
    signal.throwIfAborted();
    const batch = `check-${name}-${new Date().toISOString().slice(0, 19).replaceAll(/[-:]/g, "")}`;
    const folder = path.join(CHECKS, batch);
    await mkdir(folder, { recursive: true });
    const started = Date.now();
    const record: RunRecord = await doRun({ batch, position: 1, setting: null, failure: "none", project, facts, readyMs: usual, imageTag, inputs: "check", repeat: false, attempt: 1, round: null, momentMs: null }, folder, signal);
    const m = record.metrics;
    if (record.status !== "valid" || !m) failed.push(`normal traffic: ${record.reasons.join("; ")}`);
    else if (m.failed > 0) failed.push(`normal traffic: ${m.failed} of ${m.requests} requests got a wrong answer: ${Object.entries(m.failureReasons).slice(0, 3).map(([r, n]) => `${n} x ${r}`).join("; ")}`);
    else if (m.slow > 20) failed.push(`normal traffic: ${m.slow} of ${m.requests} requests took longer than half a second. The app is too slow for this test`);
    else ok(`${m.requests} requests, none failed, ${m.slow} slow, usual answer in ${m.p50?.toFixed(1)} ms${record.markerSurvived ? ". The marker was saved and read back" : ""}`);
    if (failed.length > 0) {
      console.log(`  The details are in ${path.relative(process.cwd(), folder)}`);
      return;
    }
    await saveJson(path.join(CHECKS, `${name}.json`), {
      project: name, passedAt: new Date().toISOString(), checksum: await checksumFor(project, imageTag), imageTag, readyMs: usual,
      extraSeconds: Math.max(15, Math.round((Date.now() - started) / 1000 - 90)), internet, sources: await sourcesOf(project),
    } satisfies Checked);
  });
  if (stopped) throw new Error("The check was stopped. Everything was cleaned up, and nothing was saved.");
  if (failed.length > 0) throw new Error(`${name} did not pass the check:\n  - ${failed.join("\n  - ")}`);
  console.log(`\n${project.title} passed. You can now start tests on the website, or for example with:\n  pnpm run experiment judge --project ${name} --setting ${facts.settings.find((s) => s.failures.length > 0)?.name ?? "..."} --failure ${facts.settings.find((s) => s.failures.length > 0)?.failures[0] ?? "..."} --rounds 1`);
}
