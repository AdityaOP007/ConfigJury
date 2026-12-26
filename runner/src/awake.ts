// Keeps the laptop awake while an experiment runs.
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { run } from "../../scripts/lib.mjs";

const WHO = "configjury-runner";

/** Blocks sleep, idle and closing the lid. Returns the function that allows them again. */
export async function stayAwake(): Promise<() => void> {
  // "cat" ends when this program ends, for any reason, because its input closes. So the
  // block can never stay behind. "detached" keeps Ctrl+C from ending it too early.
  const child = spawn("systemd-inhibit",
    ["--what=sleep:idle:handle-lid-switch", "--mode=block", `--who=${WHO}`, "--why=An experiment is running", "cat"],
    { stdio: ["pipe", "ignore", "ignore"], detached: true });
  child.on("error", () => {});
  child.stdin.on("error", () => {});
  for (let attempt = 0; attempt < 20; attempt++) {
    await sleep(100);
    const list = await run("systemd-inhibit", ["--list", "--no-pager"]).catch(() => "");
    if (list.split("\n").some((line) => line.includes(WHO) && line.trimEnd().endsWith("block"))) return () => child.stdin.end();
  }
  child.stdin.end();
  throw new Error("Could not keep the laptop awake with systemd-inhibit, so nothing was started.");
}
