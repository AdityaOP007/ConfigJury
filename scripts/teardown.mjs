import { createInterface } from "node:readline/promises";
import { CLUSTER, clusterExists, main, run } from "./lib.mjs";

await main(async () => {
  if (!(await clusterExists())) {
    console.log(`Cluster "${CLUSTER}" does not exist. Nothing to delete.`);
    return;
  }
  if (!process.stdin.isTTY) throw new Error("Teardown needs a person to confirm it in a terminal.");
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await prompt.question(`This deletes the kind cluster "${CLUSTER}" and all its data. Type ${CLUSTER} to confirm: `);
  prompt.close();
  if (answer.trim() !== CLUSTER) {
    console.log("Cancelled. Nothing was deleted.");
    return;
  }
  await run("kind", ["delete", "cluster", "--name", CLUSTER], { show: true });
});
