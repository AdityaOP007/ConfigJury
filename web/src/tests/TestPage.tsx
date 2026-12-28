import { useEffect, useState } from "react";
import type { Failure, TestAnswer } from "../../../api/src/types.ts";
import { minutes, moment, runLink, SHOP, signed, testsLink } from "../data.ts";
import { ProblemBox, Show } from "../states.tsx";
import { Test } from "../SettingPage.tsx";
import { FAILURE_NAMES, OutOfDate, VerdictMark, WORDS } from "../verdict.tsx";
import { useLive } from "./live.ts";
import { CancelButton, KIND, LostBox, WorkerOff } from "./parts.tsx";

const isOver = (t: TestAnswer) => t.state !== "waiting" && t.state !== "running";
const STEPS = ["install", "load", "failure", "cleanup"] as const;
// The runner reports a stall when it has ended. So for a stall, the visitors' step contains it.
const WATCH: Record<Failure, string> = { gentle: "One copy was removed. Watch what happens", crash: "One copy has crashed. Watch what happens", freeze: "One copy is frozen. Watch what happens", stall: "The stall is over. Watch the shop recover" };
const stepName = (step: (typeof STEPS)[number], failure: Failure, app: string) => ({
  install: `Set up a fresh copy of ${app}`, load: failure === "stall" ? "Send visitors, then stall the database" : "Send visitors", failure: WATCH[failure], cleanup: "Save the results and delete the copy",
})[step];

const appOf = (t: TestAnswer) => (t.project === SHOP ? "the shop" : t.projectTitle);

/** Counts the seconds of the current step by the server's clock. */
function Elapsed({ since, now }: { since: string; now: string }) {
  const [offset, setOffset] = useState(() => Date.parse(now) - Date.now());
  const [, tick] = useState(0);
  useEffect(() => setOffset(Date.parse(now) - Date.now()), [now]);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, []);
  const s = Math.max(0, Math.round((Date.now() + offset - Date.parse(since)) / 1000));
  return <span className="text-soft tabular-nums" aria-hidden="true">{Math.floor(s / 60)}:{String(s % 60).padStart(2, "0")}</span>;
}

function Now({ t }: { t: TestAnswer }) {
  const app = appOf(t);
  const c = t.current;
  const at = c ? STEPS.indexOf(c.step) : -1;
  return (
    <section className="mb-12" data-now>
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-6">
        <h2 className="text-2xl">{t.cancelling ? "Stopping safely" : c ? (t.kind === "quick" ? "The only round" : `Round ${c.roundNumber} of 10`) : "Getting ready"}</h2>
        {t.secondsLeft !== null && <p data-left>{t.secondsLeft < 5 ? "Almost done" : `${minutes(t.secondsLeft)} left`}</p>}
      </div>
      <div className="runs-bar" role="progressbar" aria-label="Finished runs" aria-valuemin={0} aria-valuemax={t.runsPlanned} aria-valuenow={t.runsDone}>
        {Array.from({ length: t.runsPlanned }, (_, i) => <span key={i} data-run={i < t.runsDone ? "done" : c && i === c.runNumber - 1 ? "now" : "later"} />)}
      </div>
      <p className="mt-2 mb-6" data-done>{t.runsDone} of {t.runsPlanned} runs finished</p>
      {t.cancelling ? <p className="max-w-[42rem]">The runner deletes its copy of {app}. That also ends any lock in its database. This can take a minute.</p>
        : !c ? <p>{t.runsDone > 0 ? "Waiting for a quiet disk, at most two minutes." : "Checking the cluster, the images and the settings."}</p> : (
          <>
            <p className="mb-3 font-bold" aria-live="polite">Now: the {c.second && "second "}copy {c.withLine ? "with the line" : "without the line"}{c.again && ", a second try"}{c.repeatedRound && ". This round was noisy, so it is done again"}<span className="sr-only">. {stepName(c.step, t.failure, app)}</span></p>
            <ol className="space-y-1.5">
              {STEPS.map((s, i) => (
                <li key={s} className={`flex items-baseline gap-3 ${i === at ? "font-bold" : "text-soft"}`} aria-current={i === at ? "step" : undefined} data-step={s}>
                  <span aria-hidden="true" className="w-4 shrink-0 text-center">{i < at ? "✓" : i === at ? "▸" : ""}</span>
                  <span>{i <= at || s !== "failure" ? stepName(s, t.failure, app) : t.failure === "stall" ? "Watch the shop recover" : `Break it (${FAILURE_NAMES[t.failure]}) and watch`}<span className="sr-only">{i < at ? " (done)" : i > at ? " (later)" : ""}</span></span>
                  {i === at && <Elapsed since={c.stepStartedAt} now={t.now} />}
                </li>
              ))}
            </ol>
          </>
        )}
    </section>
  );
}

function SoFar({ t }: { t: TestAnswer }) {
  if (t.rounds.length === 0 && t.unusable.length === 0) return null;
  const twice = t.rounds.some((r) => r.second);
  const side = (s: TestAnswer["rounds"][number]["normal"]) => (s ? <><a href={runLink(s.run, t.project)}>{s.affected}</a>{s.noisy && " (noisy)"}</> : "not yet");
  const noisy = t.rounds.some((r) => r.normal?.noisy || r.changed?.noisy || r.second?.noisy);
  return (
    <section className="mb-12" data-so-far>
      <h2 className="mb-1 text-2xl">{isOver(t) ? "What we measured" : t.kind === "full" ? `So far, ${t.rounds.filter((r) => r.extra !== null).length} of 10 rounds` : "So far"}</h2>
      {t.kind === "full" && <p className="mb-3 font-bold" data-not-yet>{isOver(t) ? "No verdict: the test was not finished." : "Not a verdict yet"}</p>}
      <p className="mb-3 text-soft">Requests that failed or took longer than half a second.{t.kind === "full" && " The rounds come in random order."}</p>
      {t.rounds.length > 0 && (
        <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Rounds so far">
          <table className="data-table" data-table="live">
            <thead><tr>{t.kind === "full" && <th scope="col">Round</th>}<th scope="col">With the line</th>{twice && <th scope="col">Second copy with it</th>}<th scope="col">Without it</th><th scope="col">Difference</th></tr></thead>
            <tbody>{t.rounds.map((r) => (
              <tr key={r.round} data-round={r.round}>{t.kind === "full" && <th scope="row">{r.round}{r.again && " (repeated)"}</th>}<td>{side(r.normal)}</td>{twice && <td>{side(r.second)}</td>}<td>{side(r.changed)}</td><td>{r.extra === null ? "" : signed(r.extra)}</td></tr>
            ))}</tbody>
          </table>
        </div>
      )}
      {noisy && <p className="mt-3" data-noisy>Noisy: the laptop’s disk or processor was very busy for some seconds of that run. {t.kind === "full" && (t.rulesVersion ?? 0) >= 4 ? "Such a round is done again once, and the repeat counts." : "It counts, but it is marked."}</p>}
      {t.unusable.length > 0 && (
        <details className="mt-4"><summary className="font-bold">Runs that do not count ({t.unusable.length})</summary>
          <ul className="mt-2 space-y-1">{t.unusable.map((u) => <li key={u.run}><a href={runLink(u.run, t.project)}>{u.run.split("/")[1]}</a>: {u.reason}</li>)}</ul>
        </details>
      )}
    </section>
  );
}

function Outcome({ t }: { t: TestAnswer }) {
  const [round] = t.rounds;
  if (t.state === "finished" && t.verdict) {
    const b = t.result?.batches[0];
    const differs = t.original !== null && t.original !== t.verdict;
    return (
      <div className="mb-10 space-y-4" data-outcome="verdict">
        <p><VerdictMark verdict={t.verdict} big /></p>
        <OutOfDate changes={t.outdated} />
        <p className="max-w-[44rem]">{b && `Without the line, things got clearly worse in ${b.worse} of ${b.rounds.length} rounds${b.lostRecovery === null ? "" : `, and only the copy without it failed to recover in ${b.lostRecovery} of ${b.rounds.length}`}.`} {WORDS[t.verdict].meaning}</p>
        {t.original !== null && (
          <div className={differs ? "max-w-[44rem] border-l-4 border-ink pl-4" : "max-w-[44rem]"} data-compare={differs ? "differs" : "same"}>
            <p className="flex flex-wrap items-center gap-x-3"><span>{differs ? "The original batches say something else for this failure:" : "The original batches say the same for this failure:"}</span> <VerdictMark verdict={t.original} /></p>
            {differs && <p>Both results stay. We do not choose between them, and the original verdict is not replaced.</p>}
            {!t.sameCode && <p className="text-soft">The runner has changed since then. The load{(t.rulesVersion ?? 0) >= 3 ? " and the limits are the same. The rules are different now: each round has a second normal copy" : ", the rules and the limits are the same"}.</p>}
          </div>
        )}
      </div>
    );
  }
  if (t.state === "finished") {
    const n = round?.extra ?? null;
    return (
      <div className="mb-10 space-y-2" data-outcome="quick">
        <p className="text-xl font-bold">{n === null ? "This round could not be used, so there is nothing to compare."
          : n === 0 ? "In this one round, the line made no difference." : `In this one round, ${Math.abs(n)} ${n > 0 ? "more" : "fewer"} requests went wrong without the line.`}</p>
        {(round?.normal?.noisy || round?.changed?.noisy) && <p className="max-w-[44rem] border-l-4 border-ink pl-4" data-noisy-round><strong>Be careful with this number.</strong> The laptop’s disk or processor was very busy during this round. The difference may come from that, and not from the line.</p>}
        <p className="max-w-[44rem]">This is not a verdict. One round can be luck: even two identical copies differ a little. A full test compares ten rounds.</p>
      </div>
    );
  }
  if (t.state === "cancelled") return <p className="mb-10 max-w-[44rem]" data-outcome="cancelled"><strong>Cancelled.</strong> {t.startedAt ? "We checked that nothing was left behind in the cluster. There is no verdict." : "It never started."}</p>;
  if (t.state === "interrupted" || t.state === "failed") {
    return <div className="mb-10 space-y-3" data-outcome={t.state}><p className="text-xl font-bold">{t.state === "interrupted" ? "Interrupted, and not finished" : "Failed"}</p>{t.problem && <ProblemBox problem={t.problem} />}<p>There is no verdict.</p></div>;
  }
  return null;
}

export function TestPage({ id }: { id: number }) {
  const { loaded, lost, retry } = useLive<TestAnswer>(`tests/${id}`, 1000, isOver);
  return (
    <Show loaded={loaded} retry={retry}>
      {(t) => (
        <article className="bg-sheet px-4 py-8 sm:px-10 sm:py-12" data-state={t.state}>
          <LostBox lost={lost} />
          <p className="mb-6"><a href={testsLink(t.project)}>All tests{t.project !== SHOP && ` of ${t.projectTitle}`}</a></p>
          <header className="mb-8 flex flex-wrap items-start justify-between gap-x-8 gap-y-4">
            <div>
              <h1 tabIndex={-1} className="mb-2 text-3xl break-words sm:text-4xl"><span className="font-mono">{t.key}</span>, {FAILURE_NAMES[t.failure]}</h1>
              <p>{KIND[t.kind]}. {!isOver(t) && (t.kind === "full" ? <strong data-not-yet>Not a verdict yet.</strong> : <strong>It will give no verdict.</strong>)}</p>
              {t.development && <p className="text-soft" data-development>Development test: made to try out this website while it was being built.</p>}
            </div>
            {!isOver(t) && !t.cancelling && <CancelButton test={t} onDone={retry}>{t.state === "running" ? "Cancel test" : "Remove from the queue"}</CancelButton>}
          </header>
          {isOver(t) && <Outcome t={t} />}
          {!isOver(t) && !t.workerOn && <div className="mb-8"><WorkerOff /></div>}
          {!isOver(t) && t.problem && <div className="mb-8"><ProblemBox problem={t.problem} /></div>}
          {t.onBattery && <p className="mb-8 max-w-[44rem] border-l-4 border-ink pl-4" data-battery>The laptop runs on its battery. Plug it in: a slower processor or an empty battery can spoil the test.</p>}
          {t.state === "waiting" && !t.problem && <p className="mb-10">{t.ahead === 0 ? "It starts in a moment." : `Waiting for ${t.ahead} other ${t.ahead === 1 ? "test" : "tests"}.`} It then takes {minutes(t.estimatedSeconds)}.</p>}
          {t.state === "running" && !t.problem && <Now t={t} />}
          {t.result ? <Test test={t.result} project={t.project} /> : <SoFar t={t} />}
          <details className="border-t border-line pt-6">
            <summary className="font-bold">Details</summary>
            <dl className="mt-3 space-y-1 text-sm">
              {([["Asked for", moment(t.createdAt)], ["Started", t.startedAt && moment(t.startedAt)], ["Ended", t.finishedAt && moment(t.finishedAt)], ["Batch", t.batch], ["Seed", t.seed], ["Rules version", t.kind === "full" ? t.rulesVersion : null]] as const)
                .filter(([, v]) => v !== null).map(([k, v]) => <div key={k}><dt className="inline text-soft">{k}: </dt><dd className="inline break-all" data-field={k}>{v}</dd></div>)}
            </dl>
          </details>
        </article>
      )}
    </Show>
  );
}
