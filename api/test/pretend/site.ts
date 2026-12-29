// The real website with the pretend computer, for the browser tests.
import path from "node:path";
import { endWorld, makeWorld, set, startWorker } from "./world.ts";

const folder = process.env.PRETEND_FOLDER!, port = Number(process.env.SITE_PORT);
const w = await makeWorld(folder, Number(process.env.WORLD_PORT));
set(folder, "speed", "150");
const [{ suggester }, { pretendGitHub }, { createApp }, { connect, QUEUER }, { allProjects }] = await Promise.all([import("../../src/suggest.ts"), import("./github.ts"), import("../../src/app.ts"), import("../../src/database.ts"), import("../../src/projects.ts")]);
await allProjects(); // As scripts/site.mjs does.
const worker = startWorker(w);
createApp(connect().query, { website: path.join(import.meta.dirname, "../../../web/dist"), queue: connect(w.port, QUEUER), suggest: suggester({ gh: pretendGitHub(folder), imageTag: async () => "pretend" }) }).listen(port, "127.0.0.1");
const stop = () => { worker.kill("SIGKILL"); setTimeout(() => { endWorld(w); process.exit(); }, 1500); };
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
