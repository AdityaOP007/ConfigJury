// Gets the data: from the API, or from saved files in demo mode. The shape is the same.
import { useEffect, useState } from "react";
import type { ErrorAnswer, ErrorCode } from "../../api/src/types.ts";

export const DEMO = import.meta.env.MODE === "demo";
export type Loaded<T> = { state: "loading" } | { state: "error"; code: ErrorCode | "unreachable" } | { state: "ready"; data: T };

export async function get<T>(name: string): Promise<Loaded<T>> {
  try {
    const response = await fetch(DEMO ? `./data/${name}.json` : `./api/${name}`);
    if (response.ok) return { state: "ready", data: await response.json() };
    if (response.status === 404) return { state: "error", code: "not_found" };
    const body: Partial<ErrorAnswer> = await response.json().catch(() => ({}));
    return { state: "error", code: body.error ?? "internal" };
  } catch {
    return { state: "error", code: "unreachable" };
  }
}

export function useData<T>(name: string): { loaded: Loaded<T>; retry: () => void } {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ name: string; loaded: Loaded<T> } | null>(null);
  useEffect(() => {
    let current = true;
    setResult(null);
    void get<T>(name).then((loaded) => { if (current) setResult({ name, loaded }); });
    return () => { current = false; };
  }, [name, attempt]);
  return { loaded: result?.name === name ? result.loaded : { state: "loading" }, retry: () => setAttempt((n) => n + 1) };
}

/** "20261226T105414/51-freeze-normal" has a page of its own, but not in the demo. */
export const runLink = (id: string, project: string | null = null) => (DEMO ? undefined : project && project !== SHOP ? `#/project/${project}/run/${id}` : `#/run/${id}`);
export const SHOP = "sample-shop";
export const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
export const moment = (iso: string) => `${day(iso)}, ${iso.slice(11, 16)} UTC`;
export const minutes = (s: number) => (s < 60 ? "less than a minute" : `about ${Math.round(s / 60)} ${Math.round(s / 60) === 1 ? "minute" : "minutes"}`);
export const signed = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : "0");
export const seconds = (n: number) => `${n.toFixed(1)} s`;
export const testsLink = (project: string) => (project === SHOP ? "#/tests" : `#/project/${project}/tests`);
