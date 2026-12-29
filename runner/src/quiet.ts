// Rules version 4: before each round, wait a little for a quiet disk.
import { setTimeout as sleep } from "node:timers/promises";
import { readLaptop } from "./evidence.ts";

/** The same limit as in the noisy mark. */
export const NOISY_DISK_MS = 100;
export const QUIET_SECONDS = 10;
export const MOST_SECONDS = 120;

export interface DiskWait { seconds: number; quiet: boolean }
type Sample = Record<string, number>;

/** Waits for ten quiet seconds in a row, at most two minutes. A disk that stays busy stops nothing. */
export async function waitForQuietDisk({ signal, read = readLaptop, pause = (ms) => sleep(ms, undefined, { signal }) }: {
  signal?: AbortSignal; read?: () => Promise<Sample>; pause?: (ms: number) => Promise<unknown>;
} = {}): Promise<DiskWait> {
  const first = await read();
  let before = first, quiet = 0;
  const waited = () => Math.round((before.t! - first.t!) / 1000);
  while (quiet < QUIET_SECONDS && before.t! - first.t! < MOST_SECONDS * 1000) {
    try {
      await pause(1000);
    } catch (error) {
      if (signal?.aborted) break;
      throw error;
    }
    const now = await read();
    const perSecond = (now.waitDiskUs! - before.waitDiskUs!) / (now.t! - before.t!); // Microseconds per millisecond: the same as ms per second.
    quiet = perSecond < NOISY_DISK_MS ? quiet + 1 : 0;
    before = now;
  }
  return { seconds: waited(), quiet: quiet >= QUIET_SECONDS };
}
