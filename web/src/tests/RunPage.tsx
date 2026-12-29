import type { ReactNode } from "react";
import type { ProjectAnswer, RunAnswer, SettingsAnswer } from "../../../api/src/types.ts";
import { moment, seconds, SHOP, useData } from "../data.ts";
import { Show } from "../states.tsx";

const FAILURE: Record<string, string> = { none: "nothing was broken", gentle: "a copy was removed gently", crash: "a copy crashed", freeze: "a copy froze", stall: "the database stalled" };
const STATUS: Record<string, string> = { valid: "This run counts.", invalid: "This run does not count.", failed: "This run did not finish, so it does not count." };
const Fact = ({ name, children }: { name: string; children: ReactNode }) => <div><dt className="text-sm text-soft">{name}</dt><dd data-field={name}>{children}</dd></div>;
const ms = (n: number | null) => (n === null ? "not measured" : `${n < 10 ? n.toFixed(1) : Math.round(n)} ms`);

export function RunPage({ id, project = SHOP }: { id: string; project?: string }) {
  const isShop = project === SHOP;
  const { loaded, retry } = useData<RunAnswer>(isShop ? `runs/${id}` : `projects/${project}/runs/${id}`);
  const names = useData<SettingsAnswer | ProjectAnswer>(isShop ? "settings" : `projects/${project}`).loaded;
  const key = (setting: string) => (names.state === "ready" && ("lines" in names.data ? names.data.lines : names.data.settings).find((s) => s.name === setting)?.key) || setting;
  return (
    <Show loaded={loaded} retry={retry}>
      {(r) => {
        const test = /^web-(\d+)-/.exec(r.batch)?.[1];
        const lost = r.failure !== "stall" && r.failure !== "none";
        return (
          <article className="bg-sheet px-4 py-8 sm:px-10 sm:py-12">
            <p className="mb-6">{test ? <a href={`#/test/${test}`}>Back to test {test}</a> : /^hand-/.test(r.batch) ? <a href={`#/project/${project}/result/${r.batch}`}>Back to the test</a> : r.removedSetting ? <a href={`#/setting/${r.removedSetting}`}>{key(r.removedSetting)}</a> : <a href="#/batches">Batches</a>}</p>
            <h1 tabIndex={-1} className="mb-3 text-3xl sm:text-4xl">One run {r.removedSetting ? <>without <span className="font-mono">{key(r.removedSetting)}</span></> : "with all lines"}</h1>
            <p className="mb-10 max-w-[44rem]">In this run {FAILURE[r.failure]}. <strong>{r.replaced ? "This run is only shown. Its round was noisy, so it was done again, and the repeat counts." : STATUS[r.status]}</strong> {r.reason}</p>
            {r.requests !== null && (
              <dl className="mb-12 grid gap-x-8 gap-y-5 sm:grid-cols-2 lg:grid-cols-4">
                <Fact name="Requests">{r.requests}</Fact>
                <Fact name="Failed">{r.failed}</Fact>
                <Fact name="Slower than half a second">{r.slow}</Fact>
                <Fact name="Went wrong in total">{(r.failed ?? 0) + (r.slow ?? 0)}</Fact>
                <Fact name="Usual answer time">{ms(r.p50Ms)}</Fact>
                <Fact name="95 of 100 answers within">{ms(r.p95Ms)}</Fact>
                <Fact name="Slowest answer">{ms(r.maxMs)}</Fact>
                <Fact name="All copies working again">{!lost ? "no copy was lost" : r.readyAgainSeconds === null ? "never" : `after ${seconds(r.readyAgainSeconds)}`}</Fact>
              </dl>
            )}
            <dl className="mb-12 max-w-[46rem] space-y-3">
              <Fact name={isShop ? "A test order, placed before the failure" : "Something saved before the failure"}>{r.markerSurvived === null ? "was not checked" : r.markerSurvived ? "was still there afterwards" : "was lost"}</Fact>
              <Fact name="Was the laptop busy?">{r.noisy ? `Yes: ${r.noisy}. ${r.replaced ? "" : "The run counts, but it is marked as noisy."}` : "No"}</Fact>
              {r.slipped && <Fact name="Slipped">{r.slipped}</Fact>}
              <Fact name="Moment of the failure">{r.plannedMomentMs === null ? "not planned" : `${r.plannedMomentMs} ms into its beat, ${r.actualMomentMs === null ? "but it never happened" : `and it came within ${Math.abs(r.actualMomentMs - r.plannedMomentMs)} ms`}`}</Fact>
              <Fact name="Time">{moment(r.startedAt)}</Fact>
              <Fact name="Name"><span className="font-mono text-sm break-all">{r.id}</span></Fact>
            </dl>
            {r.usage.length > 0 && (
              <section>
                <h2 className="mb-3 text-2xl">Which lines were put to use?</h2>
                <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Lines that were used">
                  <table className="data-table" data-table="usage">
                    <thead><tr><th scope="col">Line</th><th scope="col">Used</th><th scope="col">What shows it</th></tr></thead>
                    <tbody>{r.usage.map((u) => <tr key={u.setting}><th scope="row" className="font-mono font-normal">{key(u.setting)}</th><td>{u.used}</td><td>{u.evidence}</td></tr>)}</tbody>
                  </table>
                </div>
              </section>
            )}
          </article>
        );
      }}
    </Show>
  );
}
