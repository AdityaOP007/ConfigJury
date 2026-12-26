import { setTimeout as sleep } from "node:timers/promises";
import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { Database } from "./db.js";

const DRAIN_MS = 2_000;
const FORCE_EXIT_MS = 20_000;

const config = loadConfig();
const db = new Database(config);
let shuttingDown = false;

const server = createApp(db, config.ordersEnabled, () => shuttingDown).listen(config.port, (error?: Error) => {
  if (error) throw error;
  console.log(
    `Listening on ${config.port} (DB_POOL_SIZE=${config.dbPoolSize}, REQUEST_TIMEOUT_MS=${config.requestTimeoutMs}, orders ${config.ordersEnabled ? "on" : "off"})`,
  );
});

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} received, shutting down`);
  // Kubernetes kills the pod after 30 seconds, so give up a little earlier.
  setTimeout(() => process.exit(1), FORCE_EXIT_MS).unref();
  // Kubernetes needs a moment to stop sending new requests to this copy.
  await sleep(DRAIN_MS);
  await new Promise((resolve) => server.close(resolve));
  await db.close();
  console.log("Shutdown complete");
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

// The database may start after the app, so keep trying. Until this works,
// /healthz answers 200 and /readyz answers 503.
while (!shuttingDown) {
  try {
    await db.ensureSchema();
    break;
  } catch (error) {
    console.error("Database not ready yet:", (error as Error).message);
    await sleep(1_000);
  }
}
