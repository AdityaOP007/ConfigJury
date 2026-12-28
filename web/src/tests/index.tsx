// The pages that start, watch and cancel tests, and the part that suggests a change on GitHub. They are not part of the demo.
import type { ReactNode } from "react";
import { RunPage } from "./RunPage.tsx";
import { TestPage } from "./TestPage.tsx";
import { TestsPage } from "./TestsPage.tsx";

export const TESTS_LINK: [string, string][] = [["#/tests", "Tests"]];
export { SuggestPart } from "./Suggest.tsx";

export function testsPage(route: string): { title: string; page: ReactNode } | null {
  const id = /^\/test\/(\d{1,9})$/.exec(route)?.[1], run = /^\/run\/([\w-]+\/[\w-]+)$/.exec(route)?.[1];
  const [, project, rest = ""] = /^\/project\/([a-z0-9-]+)(?:\/([\w/-]+))?$/.exec(route) ?? [];
  const [, own] = /^run\/([\w-]+\/[\w-]+)$/.exec(rest) ?? [];
  if (project && rest === "tests") return { title: "Tests", page: <TestsPage key={project} project={project} /> };
  if (project && own) return { title: "One run", page: <RunPage key={own} id={own} project={project} /> };
  if (route === "/tests") return { title: "Tests", page: <TestsPage /> };
  if (id) return { title: `Test ${id}`, page: <TestPage key={id} id={Number(id)} /> };
  if (run) return { title: "One run", page: <RunPage key={run} id={run} /> };
  return null;
}
