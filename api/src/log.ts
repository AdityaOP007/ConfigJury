// Writes down every start, cancel and suggested change, also refused ones: one line of JSON each, in a file that Git
// ignores. Only known names are written, never anything else that a request contained.
import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { ROOT } from "./files.ts";

export const ACTIONS = process.env.CONFIGJURY_ACTIONS ?? path.join(ROOT, "api/logs/actions.log");
export interface Action {
  action: "start" | "cancel" | "preview" | "suggest";
  /** "queued", "accepted", or why it was refused. */
  result: string;
  test?: number; project?: string; setting?: string; failure?: string; kind?: string;
}
export function logAction(entry: Action, file = ACTIONS): void {
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    appendFileSync(file, `${JSON.stringify({ time: new Date().toISOString(), ...entry })}\n`, { mode: 0o600 });
  } catch (error) {
    console.error("The action could not be written down:", (error as Error).message); // The action itself still counts.
  }
}
