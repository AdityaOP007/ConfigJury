import { useCallback, useEffect, useRef, useState } from "react";
import type { ErrorAnswer } from "../../../api/src/types.ts";
import { get, type Loaded } from "../data.ts";

/**
 * Asks again and again, so a refreshed page or a returning connection simply catches up.
 * After an error it keeps the last answer and says that it is old.
 */
export function useLive<T>(name: string, everyMs: number, isOver: (data: T) => boolean = () => false) {
  const [loaded, setLoaded] = useState<Loaded<T>>({ state: "loading" });
  const [lost, setLost] = useState<"unreachable" | "database_off" | null>(null);
  const [attempt, setAttempt] = useState(0);
  const over = useRef(isOver);
  useEffect(() => {
    let current = true, timer: ReturnType<typeof setTimeout>;
    const ask = async () => {
      const next = await get<T>(name);
      if (!current) return;
      setLost(next.state === "error" ? (next.code === "database_off" ? "database_off" : "unreachable") : null);
      setLoaded((old) => (next.state === "error" && old.state === "ready" && next.code !== "not_found" ? old : next));
      if (next.state !== "ready" || !over.current(next.data)) timer = setTimeout(ask, everyMs);
    };
    void ask();
    return () => { current = false; clearTimeout(timer); };
  }, [name, everyMs, attempt]);
  return { loaded, lost: loaded.state === "ready" ? lost : null, retry: useCallback(() => setAttempt((n) => n + 1), []) };
}

/** Another website cannot send this header, so the server knows that the request comes from this page. */
export async function post<T extends object>(where: string, body: object = {}): Promise<T | { problem: string }> {
  try {
    const response = await fetch(`./api/${where}`, { method: "POST", headers: { "Content-Type": "application/json", "X-ConfigJury": "1" }, body: JSON.stringify(body) });
    const answer: T | ErrorAnswer = await response.json();
    return response.ok ? (answer as T) : { problem: (answer as ErrorAnswer).message };
  } catch {
    return { problem: "The website’s server does not answer. Nothing was changed. Please try again." };
  }
}
export const send = (where: string, body: object = {}) => post<{ id: number }>(where, body);
