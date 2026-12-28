import { SuggestPart } from "#tests";
import type { FailureTest, LaterTest, Round, SettingAnswer, Shown } from "../../api/src/types.ts";
import { day, DEMO, runLink, SHOP, seconds, signed, useData } from "./data.ts";
import { batchNames, isNoisy, RecoveryChart, RoundsChart, slipOf } from "./charts.tsx";
import { CodeLine, newest } from "./SettingsPage.tsx";
import { Show } from "./states.tsx";
import { ControlLabel, FAILURE_WORDS, OutOfDate, VerdictMark, WORDS } from "./verdict.tsx";

/** The rule in words. The verdict itself is the saved one. */
function rule(s: SettingAnswer): string {
  const all = s.overall.flatMap((o) => o.failures.map((f) => f.verdict));
  const sentence: Record<Shown, string> = {
    "NEEDED": all.every((v) => v === "NEEDED")
      ? "The rule: one kind of failure with Needed is enough."
      : "The rule: one kind of failure with Needed is enough. So the line is Needed overall, and the other result stays as it is.",
    "NO EFFECT FOUND": "The rule: every kind of failure we tried must say No effect found. One other result would be enough to change it.",
    "UNPROVEN": "The rule: if the results are neither clearly Needed nor clearly without effect, we say that we do not know.",
    "BATCHES DISAGREE": "The batches did not agree, so there is no overall verdict.",
  };
  return sentence[s.verdict];
}

function Reached({ s }: { s: SettingAnswer }) {
  const phases = [...new Set(s.overall.map((o) => o.phase))];
  return (
    <section className="mb-14">
      <h2 className="mb-3 text-2xl">How we got to this verdict</h2>
      <p className="mb-4 max-w-[42rem]">
        {rule(s)} We ran the whole experiment more than once, to see whether it says the same again.
        {phases.length > 1 && " This line was tested in two phases, with different failures."}
      </p>
      <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Saved verdicts of each batch">
        <table className="data-table" data-table="overall">
          <thead><tr><th scope="col">Failure</th><th scope="col">Without the line</th><th scope="col">Verdict</th></tr></thead>
          {s.overall.map((o) => (
            <tbody key={o.batch} data-batch={o.batch}>
              <tr>
                <th scope="rowgroup" colSpan={3} className="pt-5!">
                  <span className="flex flex-wrap items-center gap-x-4">
                    <span>{o.phase}, batch {s.overall.filter((x) => x.phase === o.phase && x.startedAt <= o.startedAt).length} <span className="font-normal text-soft">{day(o.startedAt)}</span></span>
                    <span className="flex items-center gap-2 font-normal" data-overall>Overall: <VerdictMark verdict={o.verdict} /></span>
                    <span className="font-normal"><OutOfDate changes={o.outdated} short newer={newest(s)} /></span>
                  </span>
                </th>
              </tr>
              {o.failures.map((f) => {
                const test = s.tests.find((t) => t.failure === f.failure)!.batches.find((b) => b.batch === o.batch)!;
                return (
                  <tr key={f.failure} data-failure={f.failure}>
                    <td>{FAILURE_WORDS[f.failure]}</td>
                    <td>clearly worse in {test.worse} of {test.rounds.length} rounds{test.lostRecovery ? <span className="block">never recovered in {test.lostRecovery} of {test.rounds.length}</span> : null}</td>
                    <td><VerdictMark verdict={f.verdict} /></td>
                  </tr>
                );
              })}
            </tbody>
          ))}
        </table>
      </div>
    </section>
  );
}

/** Full tests that were started from the website. They stand beside the verdict and never replace it. */
function Later({ tests }: { tests: LaterTest[] }) {
  return (
    <section className="mb-14" data-later>
      <h2 className="mb-3 text-2xl">Later tests</h2>
      <p className="mb-4 max-w-[42rem]">{DEMO ? "These were made later." : "These were started later, from this website or in a terminal."} They do not change the verdict above, which comes from the original batches.</p>
      <ul className="space-y-4">
        {tests.map((t) => (
          <li key={t.batch} className="flex flex-wrap items-baseline gap-x-5 gap-y-1" data-test-id={t.id}>
            <a href={t.id === null ? `#/project/sample-shop/result/${t.batch}` : `#/test/${t.id}`}>{FAILURE_WORDS[t.failure]}, {day(t.startedAt)}</a>
            <VerdictMark verdict={t.verdict} />
            <span className={t.original !== null && t.verdict !== t.original ? "font-bold" : "text-soft"}>
              {t.original === null ? "not tested before" : t.verdict === t.original ? "the same as in the original batches" : `the original batches say: ${WORDS[t.original].word}`}
            </span>
            <OutOfDate changes={t.outdated} short />
          </li>
        ))}
      </ul>
    </section>
  );
}

const recovery = (r: Round["normal"], stall: boolean) =>
  stall ? "no copy was lost" : r.readyAgainSeconds === null ? "never" : seconds(r.readyAgainSeconds);

const RunNumber = ({ side, project }: { side: { run: string; affected: number }; project: string | null }) => {
  const href = runLink(side.run, project);
  return href ? <a href={href}>{side.affected}</a> : <>{side.affected}</>;
};

function RoundsTable({ test, project }: { test: FailureTest; project: string | null }) {
  const twice = test.batches.some((b) => b.rounds.some((r) => r.second));
  const stall = test.failure === "stall";
  return (
    <details className="mt-6">
      <summary className="font-bold">Every round as a table</summary>
      {test.batches.map((b, k) => (
        <div key={b.batch} className="mt-4 overflow-x-auto" tabIndex={0} role="region" aria-label={`${FAILURE_WORDS[test.failure]}, batch ${k + 1}`}>
          <table className="data-table" data-table="rounds" data-batch={b.batch} data-failure={test.failure}>
            <caption className="pb-1 text-left font-bold">{batchNames(test.batches)[k]} <span className="font-normal text-soft">{b.batch}</span></caption>
            <thead>
              <tr>
                <th scope="col">Round</th><th scope="col">Moment</th><th scope="col">Affected with the line</th>{twice && <th scope="col">Second copy with the line</th>}<th scope="col">Affected without it</th><th scope="col">Difference</th>
                <th scope="col">Working again with the line</th><th scope="col">Working again without it</th><th scope="col">Remarks</th>
              </tr>
            </thead>
            <tbody>
              {b.rounds.flatMap((r) => [...(r.original ? [{ r: r.original, old: true, repeat: false }] : []), { r, old: false, repeat: r.original !== undefined }]).map(({ r, old, repeat }) => (
                <tr key={`${r.round}${old}`} data-round={old ? undefined : r.round} data-original={old ? r.round : undefined} className={old ? "text-soft" : undefined}>
                  <th scope="row">{r.round}{old ? ", original (not used)" : repeat && ", repeat"}</th><td>{r.momentMs} ms</td><td><RunNumber side={r.normal} project={project} /></td>{twice && <td data-second>{r.second ? <><RunNumber side={r.second} project={project} /> ({signed(r.second.extra)})</> : "missing"}</td>}<td><RunNumber side={r.changed} project={project} /></td><td>{signed(r.extra)}</td>
                  <td>{recovery(r.normal, stall)}</td><td>{recovery(r.changed, stall)}</td>
                  <td>{[r.normal.noisy && "noisy (with the line)", r.changed.noisy && "noisy (without it)", r.second?.noisy && "noisy (second copy)", slipOf(r) && "slipped"].filter(Boolean).join(", ") || "none"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </details>
  );
}

function Remarks({ test }: { test: FailureTest }) {
  const list = test.batches.flatMap((b, k) => b.rounds.map((r) => ({ r, batch: k + 1 })));
  const noisy = list.filter(({ r }) => isNoisy(r)).length;
  const slipped = list.filter(({ r }) => slipOf(r));
  if (noisy === 0 && slipped.length === 0) return <p>No round was noisy, and none slipped.</p>;
  return (
    <ul className="list-disc space-y-1 pl-5" data-remarks>
      {noisy > 0 && <li><strong>{noisy} of {list.length} rounds were noisy.</strong> The laptop’s disk or processor was very busy for some seconds. We decided before the tests that noisy rounds count.</li>}
      {slipped.map(({ r, batch }) => <li key={batch + "-" + r.round}><strong>Round {r.round} of batch {batch} slipped.</strong> {slipOf(r)}</li>)}
    </ul>
  );
}

/** Rules version 3: two identical copies in each round show how much is only luck. */
function TwoCopies({ test }: { test: FailureTest }) {
  const extras = test.batches.flatMap((b) => b.rounds.flatMap((r) => (r.second ? [Math.abs(r.second.extra)] : [])));
  const tooNoisy = test.batches.reduce((sum, b) => sum + (b.tooNoisy ?? 0), 0);
  const bad = test.batches.reduce((sum, b) => sum + (b.badRounds ?? 0), 0);
  const repeats = test.batches.reduce((sum, b) => sum + (b.repeats ?? 0), 0);
  if (extras.length === 0) return null;
  // From rules version 4 on, one bad round can be survived, so the runner's own reason is shown.
  if (test.batches.some((b) => b.badRounds !== undefined)) return (
    <div className={bad > 0 || repeats > 3 ? "max-w-[46rem] space-y-2 border-l-4 border-ink pl-4" : "max-w-[46rem] space-y-2"} data-two-copies={bad} data-repeats={repeats}>
      <p>Every round also had a second, identical copy with the line. The two differed by at most {Math.max(...extras)}, and the limit is {test.limit}. {bad === 0 ? "So what is only luck stayed below the limit." : <strong>They clearly differed in {bad} {bad === 1 ? "round" : "rounds"}.</strong>}</p>
      {repeats > 0 && <p>{repeats} {repeats === 1 ? "round was" : "rounds were"} noisy, because the laptop was busy, and {repeats === 1 ? "was" : "were"} done again once. The repeat counts, whatever it shows. The table below shows the original too.</p>}
      {test.batches.map((b) => <p key={b.batch}>The runner’s reason: {b.reason}.</p>)}
    </div>
  );
  return (
    <p className={tooNoisy > 0 ? "max-w-[46rem] border-l-4 border-ink pl-4" : "max-w-[46rem]"} data-two-copies={tooNoisy}>
      Every round also had a second, identical copy with the line. The two differed by at most {Math.max(...extras)}, and the limit is {test.limit}.{" "}
      {tooNoisy > 0 ? <strong>They clearly differed in {tooNoisy} {tooNoisy === 1 ? "round" : "rounds"}, so this test was too noisy for a verdict.</strong> : "So what is only luck stayed below the limit."}
    </p>
  );
}

export function Test({ test, project = null }: { test: FailureTest; project?: string | null }) {
  // For a lost copy that never returns, the recovery is the story, so it comes first.
  const recoveryFirst = test.batches.some((b) => (b.lostRecovery ?? 0) > 0);
  const recoveryPart = test.failure !== "stall" && <RecoveryChart test={test} />;
  return (
    <section className="mb-14 border-t border-line pt-8" data-test={test.failure}>
      <div className="mb-3 flex flex-wrap items-center gap-x-5 gap-y-2"><h2 className="text-2xl">{test.title}</h2><VerdictMark verdict={test.verdict} /></div>
      <dl className="mb-8 max-w-[46rem] space-y-3">
        <div><dt className="font-bold">What we did</dt><dd>{test.whatHappened} We did this in {test.batches[0]!.rounds.length} rounds{test.batches.length > 1 && " per batch"}, each at a slightly different moment.</dd></div>
        <div>
          <dt className="font-bold">Was the line really put to use?</dt>
          <dd>
            Yes, in {test.batches.map((b, i) => `${b.tested} of ${b.rounds.length} rounds${test.batches.length > 1 ? ` of batch ${i + 1}` : ""}`).join(" and ")}. {test.proof}
            <span className="block text-soft">Saved with round {test.batches[0]!.rounds[0]?.round}: “{test.batches[0]!.proofExample}”</span>
          </dd>
        </div>
      </dl>
      <div className="space-y-10">
        {recoveryFirst && recoveryPart}
        <RoundsChart test={test} />
        <TwoCopies test={test} />
        {!recoveryFirst && recoveryPart}
        {test.failure === "stall" && <p>No copy was lost in this failure, so there is no recovery time to compare.</p>}
        <Remarks test={test} />
      </div>
      <RoundsTable test={test} project={project} />
      <p className="mt-4 text-sm text-soft">An affected request failed or took longer than half a second. The limit comes from {test.limitSource}, written before the tests.</p>
    </section>
  );
}

export function SettingPage({ name }: { name: string }) {
  const { loaded, retry } = useData<SettingAnswer>(`settings/${name}`);
  return (
    <Show loaded={loaded} retry={retry}>
      {(s) => (
        <article className="bg-sheet px-4 py-8 sm:px-10 sm:py-12">
          <p className="mb-6"><a href="#/">All settings</a></p>
          <header className="mb-10 max-w-[46rem]">
            <h1 tabIndex={-1} className="mb-4 font-mono text-3xl font-bold break-words sm:text-5xl">{s.key}</h1>
            <p className="mb-5 flex flex-wrap items-center gap-x-4 gap-y-2"><VerdictMark verdict={s.verdict} big />{s.control && <ControlLabel />}</p>
            {s.gone && <p className="mb-5" data-gone><strong>Already removed.</strong> This line is no longer in the settings file. The results below are from before.</p>}
            {s.outdated.length > 0 && <div className="mb-5"><OutOfDate changes={s.outdated} newer={newest(s) && `${newest(s)}. See “Later tests” below.`} /></div>}
            <p className="mb-3 text-xl font-bold">{s.summary}</p>
            <p>{s.explanation}</p>
          </header>
          <section className="mb-14">
            <h2 className="mb-3 text-2xl">{s.untested ? "The line" : "What we removed"}</h2>
            <div className="max-w-[34rem] bg-desk py-3 pr-3">{s.removed.map((text, i) => <CodeLine key={i} n={s.firstLine + i} text={text} />)}</div>
            {!s.untested && <p className="mt-2 text-soft">Nothing else was changed in that copy.</p>}
          </section>
          {s.untested ? (
            <section className="mb-14 max-w-[46rem]">
              <h2 className="mb-3 text-2xl">Why it is unproven</h2>
              <p>{s.untested.text}</p>
              <p className="mt-2 text-sm text-soft">Source: {s.untested.source}</p>
            </section>
          ) : <Reached s={s} />}
          {s.later && s.later.length > 0 && <Later tests={s.later} />}
          {(s.verdict === "NO EFFECT FOUND" || s.current?.some((c) => c.verdict === "NO EFFECT FOUND")) && <SuggestPart project={SHOP} setting={s.name} />}
          {s.tests.map((t) => <Test key={t.failure} test={t} />)}
          <section className="border-t border-line pt-8">
            <h2 className="mb-3 text-2xl">What this does not show</h2>
            <ul className="max-w-[46rem] list-disc space-y-2 pl-5">{s.notShown.map((t) => <li key={t}>{t}</li>)}</ul>
          </section>
        </article>
      )}
    </Show>
  );
}
