// Suggests a removal on GitHub: a draft pull request that deletes one line from a values file.
// Only for a line with an up-to-date NO EFFECT FOUND. First a preview, then the user confirms exactly
// that preview. Everything goes through the user's own GitHub CLI (gh). ConfigJury never sees its token,
// touches no local file or branch, and has no code that merges.
import { createHash } from "node:crypto";
import { cp, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { isMap, isScalar, LineCounter, parseDocument, type Node } from "yaml";
import { differences } from "../../scripts/chart.mjs";
import { run } from "../../scripts/lib.mjs";
import { fieldsOf, render } from "../../runner/src/chart.ts";
import { prepareImage } from "../../runner/src/check.ts";
import { imageFiles, SHOP, type Project, type ProjectSetting } from "../../runner/src/project.ts";
import type { Query } from "./database.ts";
import { notes, ROOT } from "./files.ts";
import type { Info } from "./projects.ts";
import { laterTests, oneTestResult } from "./results.ts";
import type { Failure, FailureTest, LaterTest, Round, Suggestion, SuggestionAnswer, SuggestionCheck } from "./types.ts";

type Gh = (method: string, where: string, body?: object) => Promise<any>;
type Created = { url: string; number: number } | { reasons: string[] };
export interface Suggester {
  /** Only looks at the saved verdicts. Asks nobody. */
  check: (query: Query, info: Info, setting: string) => Promise<SuggestionCheck>;
  /** Also proves the change and asks GitHub. Changes nothing. */
  preview: (query: Query, info: Info, setting: string) => Promise<SuggestionAnswer>;
  /** Creates the draft if everything is still exactly as in the preview with this id. */
  create: (query: Query, info: Info, setting: string, id: string) => Promise<Created>;
}

/** Why there is no suggestion. These sentences are shown to the user. */
class No extends Error {
  reasons: string[];
  constructor(...reasons: string[]) { super(reasons.join(" ")); this.reasons = reasons; }
}

const GITHUB = "github.com";
const askGitHub: Gh = async (method, where, body) => {
  const args = ["api", "--hostname", GITHUB, "--method", method, "-H", "X-GitHub-Api-Version: 2022-11-28", where, ...(body ? ["--input", "-"] : [])];
  const text = await run("gh", args, body ? { input: JSON.stringify(body) } : undefined).catch((error: Error) => {
    if (/not installed/.test(error.message)) throw new No("The GitHub CLI (gh) is not installed. See https://cli.github.com");
    if (/gh auth login|HTTP 401/.test(error.message)) throw new No("You are not logged in to GitHub. Run: gh auth login");
    const said = /gh: (.+)/.exec(error.message)?.[1];
    throw new No(`GitHub did not accept this${said ? `: ${said.slice(0, 200)}` : ". Is the internet on?"}`);
  });
  return text.trim() ? JSON.parse(text) : null;
};

// ---- What may be suggested at all ----
const words = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/);
const SECRET = /^(passwords?|passwd|pass|pwd|secrets?|tokens?|keys?|apikey|credentials?|creds?|certs?|certificates?|private|salt|dsn)$/;
const SECURITY = /^(security|secure|auth|oauth|oidc|authentication|authorization|authz|authn|login|session|cookie|tls|ssl|https|mtls|ca|encrypt|encrypted|encryption|crypto|privileged?|privileges|capabilities|root|user|group|rbac|roles?|serviceaccount|service|account|policy|policies|network|firewall|cors|csrf|csp|hsts|allow|allowed|deny|denied|admin|audit|seccomp|apparmor|selinux|readonly|sandbox|verify|validate|insecure)$/;

/** Lines that are never suggested, whatever a test says. A name that only looks like one is refused too. */
export function forbidden(s: Pick<ProjectSetting, "name" | "value" | "line">, env: { name: string; value?: unknown; valueFrom?: unknown } | null): string | null {
  const all = [s.name, s.value ?? "", s.line ?? "", env?.name ?? ""].flatMap(words);
  if (s.name.startsWith("control-") || all.includes("control")) return "This is a control: it tests ConfigJury itself.";
  if (all.some((w) => SECRET.test(w)) || env?.valueFrom !== undefined || /:\/\/[^/\s]*:[^/\s]*@/.test(String(env?.value ?? ""))) return "This line is about a password or another secret. No test of ConfigJury looks at that.";
  if (all.some((w) => SECURITY.test(w))) return "This line may be about security. ConfigJury tests failures, not attacks, so it never suggests removing it.";
  return null;
}

const FAILURE: Record<Failure, string> = { gentle: "gentle removal", crash: "crash", freeze: "freeze", stall: "database stall" };

const old = (failure: Failure, t: LaterTest) => `The verdict for this failure ${t.earlierRules ? `was judged by earlier rules (version ${t.earlierRules})` : "is out of date"}: ${FAILURE[failure]}. Test it again first.`;

/** The saved verdicts must say NO EFFECT FOUND for every failure that suits the line, and be up to date. */
export function verdictProblems(setting: ProjectSetting, tests: LaterTest[]): string[] {
  const reasons: string[] = [];
  if (setting.failures.length === 0) reasons.push("This line was never tested, so nothing is known about it.");
  for (const failure of setting.failures) {
    const all = tests.filter((t) => t.failure === failure), current = all.filter((t) => t.outdated.length === 0);
    if (current.length === 0) reasons.push(all.length === 0 ? `There is no test with today’s rules for this failure: ${FAILURE[failure]}.` : old(failure, all.at(-1)!));
    const other = current.find((t) => t.verdict !== "NO EFFECT FOUND");
    if (other) reasons.push(`An up-to-date test says ${other.verdict} for this failure: ${FAILURE[failure]}.`);
  }
  return reasons;
}

async function eligible(query: Query, info: Info, name: string): Promise<{ project: Project; setting: ProjectSetting; tests: Test[]; env: string | null }> {
  const project = info.project, setting = project?.settings.find((s) => s.name === name);
  if (!project || !setting) throw new No("The project’s configjury.yaml has a problem.");
  if (info.facts?.gone.includes(name)) throw new No("This line was already removed.");
  const fact = info.facts?.settings.find((s) => s.name === name);
  const refused = forbidden(setting, fact?.env ? { name: fact.env, value: fact.value } : null);
  if (refused) throw new No(refused);
  if (setting.value === null) throw new No("This line is built into the chart. It is not in your values file, so there is nothing to delete there.");
  const tests = await laterTests(query, info, name);
  const problems = verdictProblems(setting, tests);
  if (problems.length > 0) throw new No(...problems);
  return { project, setting, tests: tests.filter((t) => t.outdated.length === 0), env: fact?.env ?? null };
}

// ---- The change itself ----
/** Deletes one value from a YAML text and keeps everything else as it is, also comments. null: the value is not in it. */
export function withoutValue(text: string, where: string): { text: string; first: number; last: number } | null {
  const counter = new LineCounter();
  const document = parseDocument(text, { lineCounter: counter });
  if (document.errors.length > 0) throw new No("The values file is not valid YAML.");
  let map: unknown = document.contents;
  const keys = where.split(".");
  for (const [i, key] of keys.entries()) {
    const pair = isMap(map) ? map.items.find((p) => isScalar(p.key) && p.key.value === key) : undefined;
    if (!pair) return null;
    if (i < keys.length - 1) { map = pair.value; continue; }
    const [from, to] = [(pair.key as Node).range![0], ((pair.value as Node | null) ?? (pair.key as Node)).range![1]];
    const [first, last] = [counter.linePos(from).line, counter.linePos(Math.max(from, to - 1)).line];
    const lines = text.split("\n");
    const [before, after] = [text.slice(counter.lineStarts[first - 1], from), text.slice(to, counter.lineStarts[last] ?? text.length)];
    if (before.trim() !== "" || !/^\s*(#.*)?\s*$/.test(after)) throw new No("The value shares its line with other values. ConfigJury only deletes whole lines.");
    return { text: [...lines.slice(0, first - 1), ...lines.slice(last)].join("\n"), first, last };
  }
  return null;
}

/** The final YAML with the edited file must be the one that was tested. Otherwise the chart's own default could come back. */
async function prove(project: Project, setting: ProjectSetting, file: string, text: string): Promise<void> {
  const folder = await mkdtemp(path.join(tmpdir(), "configjury-suggest-"));
  try {
    const edited: Project = { ...project };
    if (project.valuesFiles.includes(file)) {
      const place = path.join(folder, "values.yaml");
      await writeFile(place, text);
      edited.valuesFiles = project.valuesFiles.map((f) => (f === file ? place : f));
    } else if ("path" in project.chart) {
      const chart = path.join(folder, path.basename(project.chart.path));
      await cp(project.chart.path, chart, { recursive: true });
      await writeFile(path.join(chart, path.relative(project.chart.path, file)), text);
      edited.chart = { path: chart };
    }
    const [wanted, got] = [await render(project, setting), await render(edited, null)].map(fieldsOf) as [Map<string, unknown>, Map<string, unknown>];
    const { removed, added, changed } = differences(wanted, got);
    if (removed.length + added.length + changed.length > 0) throw new No("Deleting the line from your file does not give the tested result. Probably the chart has a default of its own that would come back.");
  } catch (error) {
    if (error instanceof No) throw error;
    throw new No("The chart does not work after deleting the line from your file.");
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

const blobSha = (content: Buffer) => createHash("sha1").update(`blob ${content.length}\0`).update(content).digest("hex");

/** The repository of a file on this computer, and the file's place in it. */
async function repositoryOf(file: string): Promise<{ top: string; repository: string }> {
  const git = (...args: string[]) => run("git", ["-C", path.dirname(file), ...args]).then((s: string) => s.trim(), () => "");
  const top = await git("rev-parse", "--show-toplevel");
  if (!top) throw new No("The values file is not in a Git repository.");
  const repository = /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(await git("remote", "get-url", "origin"))?.[1];
  if (!repository) throw new No("The repository of the values file has no \"origin\" on GitHub.");
  return { top, repository };
}

/** What was tested must also be what is on GitHub: the chart, the values, and the code of the app. */
async function sameOnGitHub(gh: Gh, repository: string, sha: string, top: string, files: string[]): Promise<Map<string, string>> {
  const { tree, truncated } = await gh("GET", `repos/${repository}/git/trees/${sha}?recursive=1`);
  if (truncated) throw new No("The repository is too large to compare it with the tested files.");
  const there = new Map((tree as { path: string; sha: string }[]).map((t) => [t.path, t.sha]));
  const different: string[] = [];
  for (const file of files) {
    const place = path.relative(top, file);
    if (place.startsWith("..")) continue; // In another repository, so this pull request says nothing about it.
    if (there.get(place) !== blobSha(await readFile(file))) different.push(place);
  }
  if (different.length > 0) throw new No(`The tested files are not the ones on GitHub: ${different.slice(0, 3).join(", ")}${different.length > 3 ? ` and ${different.length - 3} more` : ""}. Push them first, or test again.`);
  return there;
}

// ---- The text ----
const row = (r: Round, name: string) => `| ${name} | ${r.normal.affected} | ${r.second?.affected ?? "missing"} | ${r.changed.affected} | ${r.extra > 0 ? "+" : ""}${r.extra} |`;
const table = (t: FailureTest) => {
  const [b] = t.batches;
  return ["| Round | With the line | Second copy with the line | Without the line | Difference from the higher one |", "| --- | --- | --- | --- | --- |",
    ...b!.rounds.flatMap((r) => [...(r.original ? [row(r.original, `${r.round}, first try, not used`)] : []), row(r, `${r.round}${r.original ? ", repeat" : ""}`)])].join("\n");
};
/** Rules version 4: which rounds were done again, and why. The table has their first numbers too. */
function repeated(t: FailureTest): string[] {
  const again = t.batches[0]!.rounds.filter((r) => r.original);
  if (again.length === 0) return [];
  const names = again.map((r) => r.round).join(", ");
  return [`${again.length === 1 ? `Round ${names} was` : `Rounds ${names} were`} done again once, because the laptop's disk or CPU was busy in the first try. This was decided without looking at the requests, and the repeat counts, whatever it shows. The table has the numbers of the first try too.`, ""];
}
/** With the version of its rules, for a link to them. */
type Test = LaterTest & { rulesVersion: number };
interface About { project: Project; setting: ProjectSetting; env: string | null; line: string; file: string; imageTag: string }

export function describe({ project, setting, env, line, file, imageTag }: About, results: { test: Test; result: FailureTest }[], links: ((file: string) => string | null)): { title: string; body: string } {
  const isShop = project.name === SHOP, note = isShop ? notes.settings[setting.name] : undefined;
  const key = setting.value!.split(".").at(-1)!;
  const repeats = setting.appDefault !== undefined && line.replace(/\s*#.*$/, "").endsWith(` ${setting.appDefault}`);
  const parts = [
    `This draft removes one line from \`${file}\`:\n\n\`\`\`diff\n${line.split("\n").map((l) => `-${l}`).join("\n")}\n\`\`\``,
    "**It is a suggestion, not a decision.** Please read the limits below before merging.",
  ];
  if (repeats) parts.push(`## Why the line seems to do nothing\n\nThe line repeats the app's own default. ${env ? `It sets \`${env}\` to ${setting.appDefault}` : `Its value is ${setting.appDefault}`}, and the app already uses ${setting.appDefault} when nothing is set. So removing it changes the file, but not how the app behaves today.`);
  parts.push(`## What was tested\n\n[ConfigJury](https://github.com/AdityaOP007/ConfigJury-Do-We-Still-Need-This-Line-) removed this line from a temporary copy of the app, sent visitors to it (20 requests per second), broke something, and compared it with two normal copies.`);
  for (const { test, result } of results) {
    const [b] = result.batches;
    const gap = Math.max(...b!.rounds.map((r) => Math.abs(r.second?.extra ?? 0)));
    const linked = [["Every run as CSV", `runner/evidence/apps/${test.batch}.csv`], ["Rules of the verdict", `runner/VERDICT-RULES-V${test.rulesVersion}.md`]]
      .flatMap(([name, file]) => { const to = links(file!); return to ? [`[${name}](${to})`] : []; });
    parts.push([
      `### ${result.title}: ${test.verdict}`, "",
      `${result.whatHappened} In ${b!.rounds.length} rounds, the copy without the line was clearly worse in ${b!.worse}. "Clearly worse" means at least ${result.limit} more affected requests than ${test.rulesVersion >= 4 ? "both normal copies" : "the normal copy"}. The two identical normal copies differed by at most ${gap}.`, "",
      `The line was really put to use in ${b!.tested} of ${b!.rounds.length} rounds. ${result.proof}`.trim(), "",
      "Requests that failed or took longer than half a second:", "", table(result), "", ...repeated(result),
      `Batch \`${test.batch}\`, ${test.startedAt.slice(0, 10)}, app image \`${imageTag}\`.${linked.length > 0 ? ` ${linked.join(", ")}.` : ""}`,
    ].join("\n"));
  }
  const limits = [
    "NO EFFECT FOUND means: not seen in these tests. It does not prove that the line can go.",
    `Only this was tried: ${setting.failures.map((f) => FAILURE[f]).join(", ")}. Another failure, or much more traffic, might still need the line.`,
    "All runs were on one laptop with a light load.",
    ...(note?.notShown ?? []),
  ];
  parts.push(`## What this does not show\n\n${limits.map((l) => `- ${l}`).join("\n")}`);
  parts.push("## Before merging\n\n- Does somebody rely on seeing this value in the file?\n- After merging, the chart is different, so ConfigJury marks its other verdicts for this app as out of date.");
  return { title: `Remove ${key}: no effect found in tests`, body: `${parts.join("\n\n")}\n` };
}

// ---- Putting it together ----
interface Prepared { suggestion: Suggestion; sha: string; blob: string; content: string }

export function suggester({ gh = askGitHub, imageTag = prepareImage }: { gh?: Gh; imageTag?: (project: Project) => Promise<string> } = {}): Suggester {
  async function prepare(query: Query, info: Info, name: string): Promise<Prepared> {
    const { project, setting, tests, env } = await eligible(query, info, name);

    // The image is built again from today's code. If that gives another one, the verdict is about an older app.
    const tag = await imageTag(project).catch(() => { throw new No("The app’s image could not be built, so nobody knows whether it is still the tested one. Is Docker running?"); });
    if (tag !== info.checked?.imageTag) throw new No("The app’s image changed since the test. Check the project and test the line again.");

    // The strongest file that sets the value. The proof below finds out whether another one sets it too.
    const candidates = [...project.valuesFiles].reverse().concat("path" in project.chart ? [path.join(project.chart.path, "values.yaml")] : []);
    let found: { file: string; old: string; edit: NonNullable<ReturnType<typeof withoutValue>> } | null = null;
    for (const file of candidates) {
      const old = await readFile(file, "utf8").catch(() => null);
      const edit = old === null ? null : withoutValue(old, setting.value!);
      if (edit) { found = { file, old: old!, edit }; break; }
    }
    if (!found) throw new No("This value is not in your values file. It comes from the chart itself.");
    const { file, old, edit } = found;
    await prove(project, setting, file, edit.text);

    const real = await realpath(file);
    const { top, repository } = await repositoryOf(real);
    const place = path.relative(top, real);
    const about = await gh("GET", `repos/${repository}`);
    if (about.archived) throw new No("The repository on GitHub is archived.");
    if (!about.permissions?.push) throw new No(`Your GitHub login may not write to ${repository}.`);
    const base: string = about.default_branch;
    const sha: string = (await gh("GET", `repos/${repository}/git/ref/heads/${base}`)).object.sha;
    const files = [...new Set([file, ...Object.keys(info.files).map((f) => path.join(ROOT, f)).filter((f) => project.valuesFiles.includes(f) || ("path" in project.chart && f.startsWith(`${project.chart.path}/`))),
      ...Object.keys((await imageFiles(project)) ?? {}).map((f) => path.join(ROOT, f))])];
    const there = await sameOnGitHub(gh, repository, sha, top, await Promise.all(files.map((f) => realpath(f))));

    const branch = `configjury/remove-${project.name}-${setting.name}`;
    if ((await gh("GET", `repos/${repository}/git/matching-refs/heads/${branch}`)).some((r: { ref: string }) => r.ref === `refs/heads/${branch}`)) {
      throw new No(`This was already suggested: the branch ${branch} exists on GitHub. Look at its pull request, or delete the branch there first.`);
    }

    const results = [];
    for (const failure of setting.failures) {
      const test = tests.filter((t) => t.failure === failure).at(-1)!;
      results.push({ test, result: (await oneTestResult(query, name, test.batch))! });
    }
    const lines = old.split("\n");
    // Links work only if the evidence is in the same repository: then it is ConfigJury's own.
    const ownRepository = top === (await realpath(ROOT));
    const { title, body } = describe({ project, setting, env, line: lines.slice(edit.first - 1, edit.last).join("\n"), file: place, imageTag: tag }, results, (f) => (ownRepository && there.has(f) ? `https://${GITHUB}/${repository}/blob/${sha}/${f}` : null));
    const [from, to] = [Math.max(1, edit.first - 3), Math.min(lines.length, edit.last + 3)];
    const diff = lines.slice(from - 1, to).map((text, i) => ({ sign: from + i >= edit.first && from + i <= edit.last ? "-" as const : " " as const, line: from + i, text }));
    const shown = { repository, base, branch, file: place, diff, title, body };
    const blob = blobSha(Buffer.from(old));
    const id = createHash("sha256").update(JSON.stringify({ shown, sha, blob, content: edit.text })).digest("hex");
    return { suggestion: { id, ...shown }, sha, blob, content: edit.text };
  }

  let busy: Promise<unknown> = Promise.resolve();
  const refusal = (error: unknown) => {
    if (error instanceof No) return error.reasons;
    throw error;
  };
  return {
    check: (query, info, name) => eligible(query, info, name).then(() => ({ possible: true, reasons: [] }), (e) => ({ possible: false, reasons: refusal(e) })),
    preview: (query, info, name) => prepare(query, info, name).then(({ suggestion }) => ({ possible: true as const, suggestion }), (e) => ({ possible: false as const, reasons: refusal(e) })),
    create(query, info, name, id) {
      const work = async (): Promise<Created> => {
        const { suggestion: s, sha, blob, content } = await prepare(query, info, name);
        if (s.id !== id) throw new No("Something changed since the preview, so nothing was created. Look at the new preview first.");
        const repository = `repos/${s.repository}`;
        await gh("POST", `${repository}/git/refs`, { ref: `refs/heads/${s.branch}`, sha });
        try {
          await gh("PUT", `${repository}/contents/${s.file.split("/").map(encodeURIComponent).join("/")}`, { message: s.title, content: Buffer.from(content).toString("base64"), sha: blob, branch: s.branch });
          const pull = await gh("POST", `${repository}/pulls`, { title: s.title, body: s.body, head: s.branch, base: s.base, draft: true });
          return { url: pull.html_url, number: pull.number };
        } catch (error) {
          // The branch is ours and only a moment old. Without its pull request it would only be in the way.
          await gh("DELETE", `${repository}/git/refs/heads/${s.branch}`).catch(() => {});
          throw error;
        }
      };
      // One after the other, so a double click finds the branch of the first one.
      const mine = busy.then(work, work).catch((e): Created => ({ reasons: refusal(e) }));
      busy = mine.catch(() => {});
      return mine;
    },
  };
}
