// The command line for adding other apps. Start it with: pnpm run app
import path from "node:path";
import { parseArgs } from "node:util";
import { main } from "../../scripts/lib.mjs";
import { check, readCheck } from "./check.ts";
import { init } from "./init.ts";
import { loadProject, projectNames } from "./project.ts";

const USAGE = `Usage: pnpm run app <command>
  list                                   all projects, and whether they were checked
  init <name> --chart <folder or oci://...> [--version 1.2.3] [--values file]
                                         suggest projects/<name>/configjury.yaml
  check <name>                           prove that the app can be tested
  suggest <name> <setting>               prepare a draft pull request that removes a line with
                                         NO EFFECT FOUND. Shows it first, and asks before creating it

Test only projects that you trust: ConfigJury builds and runs their code on this computer.
Use test data only, never real passwords or customer data. Linux only.`;

await main(async () => {
  if (process.platform !== "linux") throw new Error("ConfigJury supports Linux only: it freezes and kills processes from the cluster's node, and reads Linux's own counters.");
  const { values, positionals: [command, name, setting] } = parseArgs({
    allowPositionals: true,
    options: { chart: { type: "string" }, version: { type: "string" }, values: { type: "string" }, help: { type: "boolean", default: false } },
  });
  if (values.help || command === undefined) console.log(USAGE);
  else if (command === "list") {
    for (const project of await projectNames()) {
      const [found, checked] = [await loadProject(project).then((p) => p.title, () => "configjury.yaml has a problem"), await readCheck(project)];
      console.log(`  ${project.padEnd(24)} ${found.padEnd(32)} ${checked && !checked.elsewhere ? `checked on ${checked.passedAt.slice(0, 10)}` : "not checked yet"}`);
    }
  } else if (!name) throw new Error(`Which project?\n${USAGE}`);
  else if (command === "init") {
    if (!values.chart) throw new Error("--chart is missing: the folder of a Helm chart, or oci://...");
    const file = await init(name, { chart: values.chart, version: values.version, values: values.values });
    console.log(`Suggested ${path.relative(process.cwd(), file)}. Finish the lines marked TODO, then run: pnpm run app check ${name}`);
  } else if (command === "check") await check(name);
  else if (command === "suggest") {
    if (!setting) throw new Error("Which setting? Its name is in configjury.yaml");
    await (await import("../../api/src/suggest-cli.ts")).suggestInTerminal(name, setting);
  } else throw new Error(`Unknown command "${command}"\n${USAGE}`);
});
