// "pnpm run app suggest": the same preview and the same question as on the website.
import { createInterface } from "node:readline/promises";
import { closeReaders, resultsOf } from "./database.ts";
import { projectInfo } from "./projects.ts";
import { suggester, type Suggester } from "./suggest.ts";

/** Only the full word counts, so nothing is created by just pressing Enter. */
async function ask(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) return false;
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try { return (await terminal.question(question)).trim() === "yes"; } finally { terminal.close(); }
}

export async function suggestInTerminal(name: string, setting: string, tool: Suggester = suggester(), confirm = ask): Promise<void> {
  try {
    const info = await projectInfo(name);
    if (!info) throw new Error(`There is no project "${name}"`);
    const query = resultsOf(name);
    console.log("Checking the verdict, the change and GitHub. Nothing is created yet.");
    const answer = await tool.preview(query, info, setting);
    if (!answer.possible) throw new Error(`ConfigJury does not suggest this.\n${answer.reasons.map((r) => `  - ${r}`).join("\n")}`);
    const s = answer.suggestion;
    console.log(`\nRepository:  ${s.repository}\nNew branch:  ${s.branch}\nInto:        ${s.base}\nFile:        ${s.file}\n`);
    for (const d of s.diff) console.log(`${d.sign} ${d.text}`);
    console.log(`\nTitle: ${s.title}\n\n${s.body}`);
    if (!(await confirm("Create exactly this as a draft pull request? Type yes: "))) return void console.log("Nothing was created.");
    const made = await tool.create(query, info, setting, s.id);
    if ("reasons" in made) throw new Error(made.reasons.join("\n"));
    console.log(`Created the draft: ${made.url}\nConfigJury never merges it.`);
  } finally {
    await closeReaders();
  }
}
