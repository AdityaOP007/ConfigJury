import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { CONTEXT, NAMESPACE, OPEN_PORT, kubectl, main, requireCluster } from "./lib.mjs";

await main(async () => {
  await requireCluster();
  await kubectl(["get", "service", "sample-app", "-n", NAMESPACE]).catch(() => {
    throw new Error("The app is not deployed. Run: pnpm run deploy");
  });
  console.log(`Open http://localhost:${OPEN_PORT} in your browser. Press Ctrl+C to stop.`);

  // A port-forward is tied to one pod and ends when that pod does, so reconnect.
  // Ending almost at once means a real problem, such as port 18080 being in use.
  for (;;) {
    const started = Date.now();
    await new Promise((resolve, reject) => {
      spawn("kubectl", ["--context", CONTEXT, "port-forward", "-n", NAMESPACE, "service/sample-app", `${OPEN_PORT}:80`], { stdio: "inherit" })
        .on("error", reject)
        .on("close", resolve);
    });
    if (Date.now() - started < 3000) throw new Error(`Port-forward stopped. Is port ${OPEN_PORT} already in use?`);
    console.log("Connection to the pod ended. Reconnecting...");
    await sleep(1000);
  }
});
