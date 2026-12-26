// Turns the raw k6 log into numbers. The same definitions as in Phase 1.
export const SLOW_MS = 500;

export interface K6Request {
  n: number;
  type: string;
  start: number;
  end: number;
  status: number;
  ok: boolean;
  blocked: number;
  duration: number;
  error?: string;
}

export interface Metrics {
  requests: number;
  failed: number;
  dropped: number;
  failedPercent: number;
  /** Successful, but slower than SLOW_MS. */
  slow: number;
  p50: number | null;
  p95: number | null;
  p99: number | null;
  max: number | null;
  /** Seconds from the first to the last failed request. */
  failureSeconds: number | null;
  /** Seconds from the first to the last request that failed or was slow. */
  affectedSeconds: number | null;
  /** When that began, in seconds after the failure was caused. */
  affectedAfter: number | null;
  failureReasons: Record<string, number>;
}

/** What a user waits for: "blocked" is DNS and connecting, "duration" is the rest. */
export const waited = (r: K6Request) => r.blocked + r.duration;

export function parseRequests(k6Log: string): K6Request[] {
  return k6Log.split("\n").filter((line) => line.startsWith("REQ ")).map((line) => JSON.parse(line.slice(4)));
}

/** Seconds of the load in which the laptop itself was busy. Such a run still counts, but it is marked. */
export function noise(samples: Record<string, number>[], from: number, to: number): string[] {
  let [disk, cpu] = [0, 0];
  samples.slice(1).forEach((now, i) => {
    const before = samples[i]!;
    const seconds = (now.t! - before.t!) / 1000;
    if (now.t! < from || before.t! > to || seconds <= 0) return;
    if ((now.waitDiskUs! - before.waitDiskUs!) / 1000 / seconds >= 100) disk++;
    const total = now.cpuTotal! - before.cpuTotal!;
    if (total > 0 && 1 - (now.cpuIdle! - before.cpuIdle!) / total > 0.8) cpu++;
  });
  return [
    ...(disk > 0 ? [`programs waited 100 ms or more for the disk in ${disk} of the seconds`] : []),
    ...(cpu > 0 ? [`the CPU was over 80% busy in ${cpu} of the seconds`] : []),
  ];
}

/** The smallest value that at least p% of all values do not exceed. */
function percentile(sorted: number[], p: number): number | null {
  return sorted[Math.ceil((p / 100) * sorted.length) - 1] ?? null;
}

export function measure(requests: K6Request[], dropped: number, failureAt: number | null): Metrics {
  const byStart = requests.toSorted((a, b) => a.start - b.start);
  const failed = byStart.filter((r) => !r.ok);
  const affected = byStart.filter((r) => !r.ok || waited(r) > SLOW_MS);
  const times = requests.filter((r) => r.ok).map(waited).sort((a, b) => a - b);
  const span = (list: K6Request[]) => (list.length === 0 ? null : (list.at(-1)!.start - list[0]!.start) / 1000);
  const failureReasons: Record<string, number> = {};
  for (const r of failed) {
    const reason = `status ${r.status}: ${r.error}`;
    failureReasons[reason] = (failureReasons[reason] ?? 0) + 1;
  }
  return {
    requests: requests.length,
    failed: failed.length,
    dropped,
    failedPercent: requests.length === 0 ? 0 : (100 * failed.length) / requests.length,
    slow: affected.length - failed.length,
    p50: percentile(times, 50),
    p95: percentile(times, 95),
    p99: percentile(times, 99),
    max: percentile(times, 100),
    failureSeconds: span(failed),
    affectedSeconds: span(affected),
    affectedAfter: failureAt && affected[0] ? (affected[0].start - failureAt) / 1000 : null,
    failureReasons,
  };
}
