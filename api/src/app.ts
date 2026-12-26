// The web server: a read-only API, and the built website if there is one.
import express, { type NextFunction, type Request, type Response } from "express";
import { isOff, NotSetUp, type Query } from "./database.ts";
import { allBatches, allSettings, oneRun, oneSetting } from "./results.ts";
import type { ErrorCode } from "./types.ts";

const MESSAGES: Record<ErrorCode, [status: number, message: string]> = {
  database_off: [503, "The results database is off."],
  not_set_up: [503, "The read-only database user does not exist yet."],
  not_found: [404, "There is nothing with this name."],
  bad_input: [400, "This name is not valid."],
  internal: [500, "Something went wrong while reading the results."],
};
const fail = (res: Response, error: ErrorCode) => {
  const [status, message] = MESSAGES[error];
  res.status(status).json({ error, message });
};

const SETTING = /^[a-z][a-z-]{0,39}$/;
const BATCH = /^(practice-)?\d{8}T\d{6}(-[a-z]{1,20})?$/;
const RUN = /^\d{2,3}-[a-z0-9-]{1,60}$/;

export function createApp(query: Query, website?: string) {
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
    if (req.method !== "GET" && req.method !== "HEAD") return void res.set("Allow", "GET, HEAD").status(405).end();
    next();
  });

  const send = async (res: Response, answer: Promise<unknown>) => {
    const found = await answer;
    if (found === null) return fail(res, "not_found");
    res.set("Cache-Control", "no-store").json(found);
  };
  app.get("/api/settings", (_req, res) => send(res, allSettings(query)));
  app.get("/api/settings/:name", (req, res) => {
    if (!SETTING.test(req.params.name)) return fail(res, "bad_input");
    return send(res, oneSetting(query, req.params.name));
  });
  app.get("/api/batches", (_req, res) => send(res, allBatches(query)));
  app.get("/api/runs/:batch/:run", (req, res) => {
    const { batch, run } = req.params;
    if (!BATCH.test(batch) || !RUN.test(run)) return fail(res, "bad_input");
    return send(res, oneRun(query, `${batch}/${run}`));
  });
  app.use("/api", (_req, res) => fail(res, "not_found"));

  if (website) app.use(express.static(website));
  app.use((_req, res) => void res.status(404).type("text").send("Not found"));

  // Express knows an error handler by its four parameters.
  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (isOff(error)) return fail(res, "database_off");
    if (error instanceof NotSetUp) return fail(res, "not_set_up");
    if (error instanceof URIError) return fail(res, "bad_input");
    console.error("API error:", error instanceof Error ? error.message : "unknown"); // Only in the terminal.
    fail(res, "internal");
  });
  return app;
}
