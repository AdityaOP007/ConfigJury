// The real worker with the pretend computer.
import path from "node:path";
import { work } from "../../src/worker.ts";
import { pretendMachine } from "./world.ts";

const folder = process.argv[2]!;
const stop = new AbortController();
process.on("SIGTERM", () => stop.abort());
// The tests hold the other end. If they die or are killed, this worker ends too.
process.stdin.on("error", () => {}).on("close", () => stop.abort()).resume();
await work({ machine: pretendMachine(folder), logs: path.join(folder, "logs"), pollMs: 50, signal: stop.signal });
process.exit();
