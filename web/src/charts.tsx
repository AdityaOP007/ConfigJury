// Two small charts, drawn as SVG. Every number in them is also in the table below them.
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { FailureTest, Round, TestInBatch } from "../../api/src/types.ts";
import { seconds, signed } from "./data.ts";

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  // Measured before the first paint. Otherwise a phone would briefly show a chart that is too wide.
  useLayoutEffect(() => {
    setWidth(Math.max(260, ref.current!.getBoundingClientRect().width));
    const watcher = new ResizeObserver(([entry]) => setWidth(Math.max(260, entry!.contentRect.width)));
    watcher.observe(ref.current!);
    return () => watcher.disconnect();
  }, []);
  return { ref, width };
}

const COLOURS = ["var(--batch-1)", "var(--batch-2)", "var(--ink)", "var(--soft)"];
export const isNoisy = (r: Round) => r.normal.noisy !== null || r.changed.noisy !== null;
export const slipOf = (r: Round) => r.normal.slipped ?? r.changed.slipped;

/** Batch 1 is a circle, batch 2 a diamond. A noisy round is hollow. */
function Mark({ x, y, batch, hollow = false }: { x: number; y: number; batch: number; hollow?: boolean }) {
  const colour = COLOURS[batch % COLOURS.length];
  const paint = { fill: hollow ? "var(--sheet)" : colour, stroke: hollow ? colour : "var(--sheet)", strokeWidth: 2 };
  return batch % 2 === 0 ? <circle cx={x} cy={y} r={hollow ? 4.5 : 5.5} {...paint} /> : <path d={`M${x} ${y - 6.5}l6.5 6.5l-6.5 6.5l-6.5-6.5z`} {...paint} />;
}
const Key = ({ children, ...mark }: { batch: number; hollow?: boolean; children: ReactNode }) => (
  <li className="flex items-center gap-1.5"><svg width="16" height="16" aria-hidden="true"><Mark x={8} y={8} {...mark} /></svg>{children}</li>
);
export const batchNames = (batches: TestInBatch[]) => batches.map((_, i) => `Batch ${i + 1}`);

const Legend = ({ test, slips = false }: { test: FailureTest; slips?: boolean }) => (
  <ul className="mb-2 flex flex-wrap gap-x-5 gap-y-1 text-sm" aria-label="Legend">
    {batchNames(test.batches).map((name, i) => <Key key={name} batch={i}>{name}</Key>)}
    <Key batch={0} hollow>Hollow: noisy</Key>
    {slips && <li className="flex items-center gap-1.5"><span aria-hidden="true" className="font-bold">S</span>Slipped</li>}
  </ul>
);

function niceStep(span: number): number {
  const rough = span / 5, power = 10 ** Math.floor(Math.log10(rough));
  return [1, 2, 5, 10].map((m) => m * power).find((s) => s >= rough)!;
}

export function RoundsChart({ test }: { test: FailureTest }) {
  const { ref, width } = useWidth();
  const [chosen, setChosen] = useState<number | null>(null);
  const all = test.batches.flatMap((b) => b.rounds.map((r) => r.extra));
  const step = niceStep(Math.max(...all, test.limit) - Math.min(...all, 0));
  const top = Math.ceil((Math.max(...all, test.limit) * 1.08) / step) * step;
  const bottom = Math.min(0, Math.floor((Math.min(...all) * 1.08) / step) * step);
  // The right side is for the name of the limit, so that no mark can lie under it.
  const box = { left: 48, right: 72, top: 14, height: 260 };
  const y = (v: number) => box.top + ((top - v) / (top - bottom)) * box.height;
  const rounds = test.batches[0]?.rounds.map((r) => r.round) ?? [];
  const slot = (width - box.left - box.right) / rounds.length;
  const x = (i: number, batch: number) => box.left + slot * (i + 0.5) + (batch - (test.batches.length - 1) / 2) * Math.min(14, slot * 0.42);
  const ticks = [];
  for (let v = bottom; v <= top + 0.001; v += step) ticks.push(Math.round(v));
  const words = (i: number) => test.batches.map((b, k) => {
    const r = b.rounds[i]!;
    return `batch ${k + 1}: ${signed(r.extra)} (${r.changed.affected} without the line, ${r.normal.affected} with it${isNoisy(r) ? ", noisy" : ""}${slipOf(r) ? ", slipped" : ""})`;
  }).join("; ");
  const anySlip = test.batches.some((b) => b.rounds.some(slipOf));

  return (
    <figure>
      <figcaption className="mb-2">
        <strong>How many more requests went wrong without the line</strong>
        <span className="block text-soft">Each mark is one round, compared with {test.batches.some((b) => b.badRounds !== undefined) ? "the higher of the two normal copies" : "the normal copy"} of the same round. Zero means no difference.</span>
      </figcaption>
      <Legend test={test} slips={anySlip} />
      <div ref={ref}>
        <svg width={width} height={box.top + box.height + 44} role="group" aria-label="Chart of every round" className="block touch-pan-y" onPointerLeave={() => setChosen(null)}>
          {ticks.map((v) => (
            <g key={v}>
              <line x1={box.left} x2={width - box.right} y1={y(v)} y2={y(v)} stroke={v === 0 ? "var(--ink)" : "var(--line)"} strokeWidth={v === 0 ? 1.5 : 1} />
              <text x={box.left - 8} y={y(v)} dy="0.35em" textAnchor="end" fontSize="13" fill="var(--soft)">{signed(v)}</text>
            </g>
          ))}
          {rounds.map((n, i) => (
            <g key={n} role="img" tabIndex={0} aria-label={`Round ${n}. ${words(i)}`} data-round={n}
              onPointerEnter={() => setChosen(i)} onPointerDown={() => setChosen(i)} onFocus={() => setChosen(i)} onBlur={() => setChosen(null)}>
              <rect x={box.left + slot * i} y={box.top} width={slot} height={box.height + 24} fill={chosen === i ? "var(--ink)" : "transparent"} fillOpacity={0.07} />
              <text x={box.left + slot * (i + 0.5)} y={box.top + box.height + 18} textAnchor="middle" fontSize="13" fill="var(--soft)">{n}</text>
            </g>
          ))}
          <line x1={box.left} x2={width - box.right} y1={y(test.limit)} y2={y(test.limit)} stroke="var(--soft)" strokeWidth="1.5" strokeDasharray="6 4" pointerEvents="none" />
          <text x={width - box.right + 6} y={y(test.limit)} dy="0.35em" fontSize="13" fill="var(--ink)" pointerEvents="none" data-limit>Limit {signed(test.limit)}</text>
          <g pointerEvents="none">
            {test.batches.flatMap((b, k) => b.rounds.map((r, i) => (
              <g key={`${b.batch}-${r.round}`}>
                <Mark x={x(i, k)} y={y(r.extra)} batch={k} hollow={isNoisy(r)} />
                {slipOf(r) && <text x={x(i, k)} y={y(r.extra) - 11} textAnchor="middle" fontSize="13" fontWeight="700" fill="var(--ink)">S</text>}
              </g>
            )))}
          </g>
          <text x={box.left + (width - box.left - box.right) / 2} y={box.top + box.height + 38} textAnchor="middle" fontSize="13" fill="var(--soft)">Round</text>
        </svg>
      </div>
      <p className="mt-1 text-sm">From the limit of {signed(test.limit)} on, a round counts as clearly worse.</p>
      <p className="mt-1 min-h-12 text-sm sm:min-h-6 text-soft" aria-hidden="true">{chosen === null ? "Point at a round, or tap it, to read its numbers." : `Round ${rounds[chosen]}. ${words(chosen)}`}</p>
    </figure>
  );
}

/** How long it took until all copies worked again, with the line and without it. */
export function RecoveryChart({ test }: { test: FailureTest }) {
  const { ref, width } = useWidth();
  const rows = (["normal", "changed"] as const).map((side) => {
    const runs = test.batches.flatMap((b, k) => b.rounds.map((r) => ({ batch: k, time: r[side].readyAgainSeconds, noisy: r[side].noisy !== null })));
    const times = runs.map((r) => r.time).filter((t) => t !== null);
    return { side, runs, times, never: runs.length - times.length, name: side === "normal" ? "With the line" : "Without the line" };
  });
  const longest = Math.max(1, ...rows.flatMap((r) => r.times));
  const step = niceStep(longest), end = Math.ceil(longest / step) * step;
  const left = 8, neverWidth = rows.some((r) => r.never > 0) ? Math.min(150, width * 0.34) : 16;
  const x = (t: number) => left + (t / end) * (width - left - neverWidth);
  const words = (r: (typeof rows)[number]) => {
    const total = r.runs.length, parts = [];
    if (r.times.length > 0) parts.push(`${r.times.length === total ? "all" : `${r.times.length} of`} ${total} rounds, after ${Math.min(...r.times).toFixed(1)} to ${seconds(Math.max(...r.times))}`);
    if (r.never > 0) parts.push(`never, in ${r.never} of ${total} rounds`);
    return parts.join("; ");
  };
  const ticks = [];
  for (let t = 0; t <= end + 0.001; t += step) ticks.push(t);
  return (
    <figure data-recovery={test.failure}>
      <figcaption className="mb-3">
        <strong>How long until all copies worked again</strong>
        <span className="block text-soft">Seconds after the failure. “Never” means not before the test ended.</span>
      </figcaption>
      <dl className="mb-3 grid gap-x-4 sm:grid-cols-[9rem_1fr]">
        {rows.map((r) => <div key={r.side} className="contents"><dt className="font-bold">{r.name}</dt><dd data-side={r.side}>{words(r)}</dd></div>)}
      </dl>
      <Legend test={test} />
      <div ref={ref}>
        <svg width={width} height={138} aria-hidden="true" className="block">
          {ticks.map((t) => (
            <g key={t}>
              <line x1={x(t)} x2={x(t)} y1={6} y2={112} stroke="var(--line)" />
              <text x={x(t)} y={130} textAnchor={t === 0 ? "start" : "middle"} fontSize="13" fill="var(--soft)">{t} s</text>
            </g>
          ))}
          {rows.map((r, i) => (
            <g key={r.side}>
              <text x={left + 4} y={20 + i * 54} fontSize="13" fill="var(--ink)">{r.name}</text>
              <line x1={left} x2={x(end)} y1={40 + i * 54} y2={40 + i * 54} stroke="var(--line)" />
              {r.runs.map((run, k) => run.time !== null && <Mark key={k} x={x(run.time)} y={40 + i * 54 + (run.batch === 0 ? -6 : 6)} batch={run.batch} hollow={run.noisy} />)}
              {r.never > 0 && (
                <g>
                  <rect x={x(end) + 16} y={24 + i * 54} width={neverWidth - 20} height={30} fill="var(--needed)" />
                  <text x={x(end) + 16 + (neverWidth - 20) / 2} y={44 + i * 54} textAnchor="middle" fontSize="14" fontWeight="700" fill="var(--needed-ink)">Never: {r.never}</text>
                </g>
              )}
            </g>
          ))}
        </svg>
      </div>
    </figure>
  );
}
