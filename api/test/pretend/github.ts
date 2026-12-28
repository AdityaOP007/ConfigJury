// A GitHub that is only a file in the folder of the tests. It answers the few questions that suggest.ts asks.
// The files "on GitHub" are the ones on this computer, as if everything had been pushed.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ROOT } from "../sources.ts";
import { read } from "./world.ts";

export interface Call { method: string; where: string; body?: any }
export const callsTo = (folder: string): Call[] => (read(folder, "github-calls") ?? "").split("\n").filter(Boolean).map((l) => JSON.parse(l));
export const BASE = "b".repeat(40);
const hash = (content: Buffer) => createHash("sha1").update(`blob ${content.length}\0`).update(content).digest("hex");

/** The file "github" in the folder changes its behaviour: "moved", "changed", "no-rights" or "pull-fails". */
export function pretendGitHub(folder: string) {
  const branches = new Set<string>();
  return async (method: string, where: string, body?: any): Promise<any> => {
    writeFileSync(path.join(folder, "github-calls"), `${JSON.stringify({ method, where, body })}\n`, { flag: "a" });
    const mood = read(folder, "github");
    const at = where.replace(/^repos\/[^/]+\/[^/?]+\/?/, "");
    if (method === "GET" && at === "") return { default_branch: "main", archived: false, permissions: { push: mood !== "no-rights" } };
    if (method === "GET" && at === "git/ref/heads/main") return { object: { sha: mood === "moved" ? "c".repeat(40) : BASE } };
    if (method === "GET" && at.startsWith("git/trees/")) {
      const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], { cwd: ROOT, encoding: "utf8" }).split("\0").filter((f) => f && existsSync(path.join(ROOT, f)));
      return { truncated: false, tree: files.map((f) => ({ path: f, sha: mood === "changed" && f === "sample-app/src/config.ts" ? "0".repeat(40) : hash(readFileSync(path.join(ROOT, f))) })) };
    }
    if (method === "GET" && at.startsWith("git/matching-refs/heads/")) return [...branches].map((b) => ({ ref: b }));
    if (method === "POST" && at === "git/refs") return void branches.add(body.ref);
    if (method === "PUT" && at.startsWith("contents/")) return {};
    if (method === "POST" && at === "pulls") {
      if (mood === "pull-fails") throw new Error("pretend failure");
      return { html_url: "https://github.com/pretend/repository/pull/7", number: 7 };
    }
    if (method === "DELETE" && at.startsWith("git/refs/heads/")) return void branches.delete(`refs/${at.slice("git/refs/".length)}`);
    throw new Error(`the pretend GitHub does not know ${method} ${where}`);
  };
}
