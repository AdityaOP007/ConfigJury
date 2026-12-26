// The pages that start, watch and cancel tests. They are not part of the demo.
import type { ReactNode } from "react";
import { RunPage } from "./RunPage.tsx";
import { TestPage } from "./TestPage.tsx";
import { TestsPage } from "./TestsPage.tsx";

export const TESTS_LINK: [string, string][] = [["#/tests", "Tests"]];
export function testsPage(route: string): { title: string; page: ReactNode } | null {
  const id = /^\/test\/(\d{1,9})$/.exec(route)?.[1], run = /^\/run\/([\w-]+\/[\w-]+)$/.exec(route)?.[1];
  if (route === "/tests") return { title: "Tests", page: <TestsPage /> };
  if (id) return { title: `Test ${id}`, page: <TestPage key={id} id={Number(id)} /> };
  if (run) return { title: "One run", page: <RunPage key={run} id={run} /> };
  return null;
}
