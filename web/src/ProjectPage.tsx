// Every other project: its lines, and the tests that were made with it. The demo has these pages too.
import { SuggestPart } from "#tests";
import type { ProjectAnswer, ProjectResult, ProjectSummary } from "../../api/src/types.ts";
import { day, DEMO, moment, SHOP, testsLink, useData } from "./data.ts";
import { Test } from "./SettingPage.tsx";
import { ProblemBox, Show } from "./states.tsx";
import { FAILURE_NAMES, FAILURE_WORDS, OutOfDate, VerdictMark } from "./verdict.tsx";

export function ProjectPicker({ route }: { route: string }) {
  const { loaded } = useData<{ projects: ProjectSummary[] }>("projects");
  if (loaded.state !== "ready" || loaded.data.projects.length < 2) return null;
  const here = /^\/project\/([a-z0-9-]+)/.exec(route)?.[1] ?? SHOP;
  return (
    <label className="flex items-baseline gap-2 sm:ml-auto">
      <span className="text-soft">Project</span>
      <select value={here} onChange={(e) => { location.hash = e.target.value === SHOP ? "#/" : `#/project/${e.target.value}`; }}
        className="max-w-[16rem] cursor-pointer border-2 border-ink bg-sheet px-2 py-1 font-bold" data-picker>
        {!loaded.data.projects.some((p) => p.name === here) && <option value={here}>{here}</option>}
        {loaded.data.projects.map((p) => <option key={p.name} value={p.name}>{p.title}</option>)}
      </select>
    </label>
  );
}

export function ProjectPage({ name }: { name: string }) {
  const { loaded, retry } = useData<ProjectAnswer>(`projects/${name}`);
  return (
    <Show loaded={loaded} retry={retry}>
      {(p) => (
        <article className="bg-sheet px-4 py-8 sm:px-10 sm:py-12" data-project={p.name}>
          <h1 tabIndex={-1} className="mb-4 text-3xl break-words sm:text-5xl">{p.title}</h1>
          <p className="mb-10 max-w-[44rem]">
            Described by <span className="font-mono break-all">projects/{p.name}/configjury.yaml</span>.
            {p.copies !== null && ` It runs with ${p.copies} copies.`} {p.checkedAt && `Checked on ${day(p.checkedAt)}.`} Its results are kept apart from every other project.
          </p>
          {p.problem && <div className="mb-10"><ProblemBox problem={p.problem} /></div>}
          <section className="mb-14">
            <h2 className="mb-3 text-2xl">{DEMO ? "Lines and their tests" : "Lines that can be tested"}</h2>
            <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Lines and their tests">
              <table className="data-table" data-table="lines">
                <thead><tr><th scope="col">Line</th><th scope="col">Failure</th><th scope="col">Full tests so far</th></tr></thead>
                <tbody>{p.lines.flatMap((l) => l.failures.map((f, i) => {
                  const own = p.tests.filter((t) => t.setting === l.name && t.failure === f);
                  return (
                    <tr key={`${l.name}-${f}`} data-line={l.name} data-failure={f}>
                      <th scope="row"><span className="font-mono font-normal">{l.key}</span>{i === 0 && l.fromFinalYaml && <span className="block text-sm font-normal text-soft">Built into the chart, so it is removed from the final YAML</span>}{i === 0 && l.gone && <span className="block text-sm font-normal text-soft">Already removed from the values</span>}</th>
                      <td>{FAILURE_WORDS[f]}</td>
                      <td>{own.length === 0 ? <span className="text-soft">Not tested yet</span> : (
                        <ul className="space-y-1">{own.map((t) => <li key={t.batch} className="flex flex-wrap items-baseline gap-x-4"><VerdictMark verdict={t.verdict} /><a href={`#/project/${p.name}/result/${t.batch}`}>{day(t.startedAt)}</a><OutOfDate changes={t.outdated} short /></li>)}</ul>
                      )}</td>
                    </tr>
                  );
                }))}</tbody>
              </table>
            </div>
          </section>
          {!DEMO && <p><a href={testsLink(p.name)}>Test a line of this project</a></p>}
        </article>
      )}
    </Show>
  );
}

export function ResultPage({ project, batch }: { project: string; batch: string }) {
  const { loaded, retry } = useData<ProjectResult>(`projects/${project}/results/${batch}`);
  return (
    <Show loaded={loaded} retry={retry}>
      {(t) => (
        <article className="bg-sheet px-4 py-8 sm:px-10 sm:py-12" data-result={t.batch}>
          <p className="mb-6">{project === SHOP ? <a href={`#/setting/${t.setting}`}>{t.key}</a> : <a href={`#/project/${project}`}>All lines of this project</a>}</p>
          <h1 tabIndex={-1} className="mb-5 text-3xl break-words sm:text-4xl"><span className="font-mono">{t.key}</span>, {FAILURE_NAMES[t.failure]}</h1>
          <p className="mb-3"><VerdictMark verdict={t.verdict} big /></p>
          {t.outdated.length > 0 && <div className="mb-5"><OutOfDate changes={t.outdated} /></div>}
          <p className="mb-10 max-w-[44rem]">Saved reason: {t.reason}. <span className="text-soft">Rules version {t.rulesVersion}. {moment(t.startedAt)}, {t.test === null ? "started in a terminal" : <a href={`#/test/${t.test}`}>test {t.test}</a>}.</span></p>
          <Test test={t.result} project={project} />
          {t.verdict === "NO EFFECT FOUND" && <SuggestPart project={project} setting={t.setting} />}
          <p className="text-sm text-soft">Name of the results: <span className="font-mono break-all">{t.batch}</span></p>
        </article>
      )}
    </Show>
  );
}
