// The web server: the API and the built website. Results can only be read. The only things that
// can be changed are the queue (start a test, and cancel one) and, after a preview, a draft on GitHub.
import express, { type NextFunction, type Request, type Response } from "express";
import { isOff, NotSetUp, resultsOf, type Database, type Query } from "./database.ts";
import { logAction } from "./log.ts";
import { allProjects, projectInfo, SHOP } from "./projects.ts";
import { cancel, findTest, QueueFull, readStart, start } from "./queue.ts";
import { allBatches, allSettings, oneProject, oneProjectResult, oneRun, oneSetting } from "./results.ts";
import type { Suggester } from "./suggest.ts";
import { allTests, oneTest } from "./tests.ts";
import type { ErrorCode } from "./types.ts";

const MESSAGES: Record<ErrorCode, [status: number, message: string]> = {
  database_off: [503, "The results database is off."],
  not_set_up: [503, "The website's database users do not exist yet."],
  not_found: [404, "There is nothing with this name."],
  bad_input: [400, "This name is not valid."],
  not_from_here: [403, "Tests can only be started and cancelled from ConfigJury's own page."],
  queue_full: [409, "The queue is full. Wait for a test to end, or remove one."],
  already_over: [409, "This test is already over."],
  not_possible: [409, "This change cannot be suggested."],
  internal: [500, "Something went wrong while reading the results."],
};
const fail = (res: Response, error: ErrorCode) => {
  const [status, message] = MESSAGES[error];
  res.locals.result = error;
  res.status(status).json({ error, message });
};

const SETTING = /^[a-z][a-z-]{0,39}$/;
const BATCH = /^(practice-|web-\d{1,9}-|hand-[a-z0-9-]{1,30}-)?\d{8}T\d{6}(-[a-z]{1,20})?$/;
const RUN = /^\d{2,3}-[a-z0-9-]{1,60}$/;

const TEST = /^[1-9]\d{0,8}$/;

export interface AppOptions {
  website?: string;
  /** Without a queue nothing can be started, and there is no route for it. */
  queue?: Database;
  /** For the demo's saved copy: only results whose files are in Git, and nothing about this computer. */
  saved?: boolean;
  /** Suggesting a change on GitHub. Without it, there is no route for it. */
  suggest?: Suggester;
  /** Where the results of other projects are read. */
  resultsFor?: (project: string) => Query;
  log?: typeof logAction;
}

/**
 * Could another website have sent this request? A browser always says where a POST comes from.
 * The own header is a second lock: another website may only send it after asking us, and we never agree.
 */
function isFromOwnPage(req: Request): boolean {
  const site = req.headers["sec-fetch-site"];
  return req.headers.origin === `http://${req.headers.host}` && (site === undefined || site === "same-origin")
    && req.headers["x-configjury"] === "1" && /^application\/json(;|$)/i.test(req.headers["content-type"] ?? "");
}

export function createApp(query: Query, { website, queue, saved = false, suggest, resultsFor = (p) => (p === SHOP ? query : resultsOf(p)), log = logAction }: AppOptions = {}) {
  const which = saved ? "saved" : "all";
  const app = express();
  app.disable("x-powered-by");

  app.use((req, res, next) => {
    // Another website could point its own name at this computer. Only local names are answered.
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host ?? "")) return void res.status(403).end();
    res.set({
      "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    });
    if (req.method === "GET" || req.method === "HEAD") return next();
    const known = (queue && /^\/api\/tests(\/\d+\/cancel)?$/.test(req.path)) || (suggest && /^\/api\/suggestions\/(preview|create)$/.test(req.path));
    if (!known || req.method !== "POST") return void res.set("Allow", "GET, HEAD").status(405).end();
    // Refused requests are written down too.
    res.on("finish", () => {
      const action = req.path.startsWith("/api/suggestions/") ? (req.path.endsWith("/create") ? "suggest" as const : "preview" as const) : req.path.endsWith("/cancel") ? "cancel" as const : "start" as const;
      log({ action, result: res.locals.result ?? "internal", ...res.locals.about });
    });
    if (!isFromOwnPage(req)) return fail(res, "not_from_here");
    next();
  });

  const send = async (res: Response, answer: Promise<unknown>) => {
    const found = await answer;
    if (found === null) return fail(res, "not_found");
    res.set("Cache-Control", "no-store").json(found);
  };
  app.get("/api/settings", (_req, res) => send(res, allSettings(query, which)));
  app.get("/api/settings/:name", (req, res) => {
    if (!SETTING.test(req.params.name)) return fail(res, "bad_input");
    return send(res, oneSetting(query, req.params.name, which));
  });
  app.get("/api/batches", (_req, res) => send(res, allBatches(query)));
  app.get("/api/runs/:batch/:run", (req, res) => {
    const { batch, run } = req.params;
    if (!BATCH.test(batch) || !RUN.test(run)) return fail(res, "bad_input");
    return send(res, oneRun(query, `${batch}/${run}`));
  });
  {
    const about = async (res: Response, name: string, answer: (info: NonNullable<Awaited<ReturnType<typeof projectInfo>>>) => Promise<unknown>) => {
      const info = await projectInfo(name); // Knows only real folders, so no other name gets any further.
      return info ? send(res, answer(info)) : fail(res, "not_found");
    };
    app.get("/api/projects", (_req, res) => send(res, allProjects().then((projects) => ({ projects: saved ? projects.map((p) => ({ ...p, checkedAt: null })) : projects }))));
    app.get("/api/projects/:project", (req, res) => about(res, req.params.project, (info) => oneProject(resultsFor(info.name), info, which)));
    app.get("/api/projects/:project/results/:batch", (req, res) => {
      if (!BATCH.test(req.params.batch)) return fail(res, "bad_input");
      return about(res, req.params.project, (info) => oneProjectResult(resultsFor(info.name), info, req.params.batch, which));
    });
    app.get("/api/projects/:project/runs/:batch/:run", (req, res) => {
      const { project, batch, run } = req.params;
      if (!BATCH.test(batch) || !RUN.test(run)) return fail(res, "bad_input");
      return about(res, project, (info) => oneRun(resultsFor(info.name), `${batch}/${run}`));
    });
  }
  if (queue) {
    app.get("/api/tests", (req, res) => {
      const project = req.query.project ?? SHOP;
      if (typeof project !== "string") return fail(res, "bad_input");
      return send(res, projectInfo(project).then((info) => info && allTests(resultsFor(info.name), queue.query, info.name)));
    });
    app.get("/api/tests/:id", (req, res) => {
      if (!TEST.test(req.params.id)) return fail(res, "bad_input");
      return send(res, oneTest(resultsFor, queue.query, Number(req.params.id)));
    });
    app.post("/api/tests", express.json({ limit: "1kb" }), async (req, res) => {
      const wanted = await readStart(req.body);
      if (!wanted) return fail(res, "bad_input");
      const { requestId: _, ...about } = wanted;
      res.locals.about = about;
      const id = await start(queue, wanted);
      res.locals.about = { test: id, ...about };
      res.locals.result = "queued";
      res.status(201).json({ id });
    });
    app.post("/api/tests/:id/cancel", async (req, res) => {
      if (!TEST.test(req.params.id)) return fail(res, "bad_input");
      const test = await findTest(queue.query, Number(req.params.id));
      res.locals.about = { test: Number(req.params.id), ...(test && { project: test.project, setting: test.setting, failure: test.failure, kind: test.kind }) };
      const done = await cancel(queue.query, Number(req.params.id));
      if (!done) return fail(res, done === null ? "not_found" : "already_over");
      res.locals.result = "accepted";
      res.status(202).json({ id: Number(req.params.id) });
    });
  }
  if (suggest) {
    // Only names of real projects and lines get any further.
    const about = async (project: unknown, setting: unknown) => {
      if (typeof project !== "string" || typeof setting !== "string" || !SETTING.test(setting)) return null;
      const info = await projectInfo(project);
      return info?.project?.settings.some((s) => s.name === setting) ? { info, setting } : null;
    };
    app.get("/api/suggestions/:project/:setting", async (req, res) => {
      const wanted = await about(req.params.project, req.params.setting);
      if (!wanted) return fail(res, "not_found");
      return send(res, suggest.check(resultsFor(wanted.info.name), wanted.info, wanted.setting));
    });
    // The preview asks GitHub and changes nothing. It is a POST so that no other website can cause it.
    app.post("/api/suggestions/preview", express.json({ limit: "1kb" }), async (req, res) => {
      const wanted = await about(req.body?.project, req.body?.setting);
      if (!wanted) return fail(res, "bad_input");
      const answer = await suggest.preview(resultsFor(wanted.info.name), wanted.info, wanted.setting);
      res.locals.about = { project: wanted.info.name, setting: wanted.setting };
      res.locals.result = answer.possible ? "shown" : "not_possible";
      res.json(answer);
    });
    app.post("/api/suggestions/create", express.json({ limit: "1kb" }), async (req, res) => {
      const wanted = await about(req.body?.project, req.body?.setting);
      if (!wanted || typeof req.body.id !== "string" || !/^[0-9a-f]{64}$/.test(req.body.id)) return fail(res, "bad_input");
      res.locals.about = { project: wanted.info.name, setting: wanted.setting };
      const answer = await suggest.create(resultsFor(wanted.info.name), wanted.info, wanted.setting, req.body.id);
      if ("reasons" in answer) {
        res.locals.result = "not_possible";
        return void res.status(409).json({ error: "not_possible", message: answer.reasons.join(" ") });
      }
      res.locals.result = "created";
      res.status(201).json(answer);
    });
  }
  app.use("/api", (_req, res) => fail(res, "not_found"));

  if (website) app.use(express.static(website));
  app.use((_req, res) => void res.status(404).type("text").send("Not found"));

  // Express knows an error handler by its four parameters.
  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (isOff(error)) return fail(res, "database_off");
    if (error instanceof NotSetUp) return fail(res, "not_set_up");
    if (error instanceof QueueFull) return fail(res, "queue_full");
    // A body that is too long or is not JSON. Express gives these errors a number below 500.
    if (error instanceof URIError || Number((error as { status?: number }).status) < 500) return fail(res, "bad_input");
    console.error("API error:", error instanceof Error ? error.message : "unknown"); // Only in the terminal.
    fail(res, "internal");
  });
  return app;
}
