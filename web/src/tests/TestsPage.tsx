import { useState, type FormEvent, type ReactNode } from "react";
import type { Choice, Failure, TestKind, TestsAnswer, TestSummary } from "../../../api/src/types.ts";
import { minutes, moment, SHOP } from "../data.ts";
import { ProblemBox, Show } from "../states.tsx";
import { ControlLabel, FAILURE_NAMES, OutOfDate, VerdictMark } from "../verdict.tsx";
import { send, useLive } from "./live.ts";
import { Button, CancelButton, KIND, LostBox, WorkerOff } from "./parts.tsx";

const Option = ({ name, value, checked, onChoose, children }: { name: string; value: string; checked: boolean; onChoose: () => void; children: ReactNode }) => (
  <label className="flex cursor-pointer items-baseline gap-3 py-1.5">
    <input type="radio" name={name} value={value} checked={checked} onChange={onChoose} className="size-4 shrink-0 translate-y-0.5 accent-ink" />
    <span>{children}</span>
  </label>
);

function StartForm({ choices, full, project }: { choices: Choice[]; full: boolean; project: string }) {
  const [setting, setSetting] = useState<string | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [kind, setKind] = useState<TestKind>("quick");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // A double click, or a second try after a lost answer, sends the same number. The queue then keeps one test.
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const line = choices.find((c) => c.setting === setting);
  const chosen = line?.failures.find((f) => f.failure === failure);
  const changed = (change: () => void) => { change(); setRequestId(crypto.randomUUID()); setProblem(null); };

  const start = async (event: FormEvent) => {
    event.preventDefault();
    if (!line || !chosen || busy) return;
    setBusy(true);
    const answer = await send("tests", { requestId, project, kind, setting: line.setting, failure: chosen.failure });
    setBusy(false);
    if ("problem" in answer) return setProblem(answer.problem);
    location.hash = `#/test/${answer.id}`;
  };
  return (
    <form onSubmit={(e) => void start(e)} className="mb-16 space-y-8">
      <fieldset>
        <legend className="mb-2 text-xl font-bold">Which line should we remove?</legend>
        <div className="grid gap-x-10 md:grid-cols-2">
          {choices.filter((c) => c.failures.length > 0).map((c) => (
            <Option key={c.setting} name="setting" value={c.setting} checked={c.setting === setting}
              onChoose={() => changed(() => { setSetting(c.setting); setFailure(c.failures.some((f) => f.failure === failure) ? failure : c.failures[0]!.failure); })}>
              <span className="font-mono">{c.key}</span>{c.control && <span className="ml-3"><ControlLabel /></span>}
            </Option>
          ))}
        </div>
        <div className="mt-4 max-w-[46rem] space-y-1 text-soft">
          {choices.filter((c) => c.cannotStart).map((c) => <p key={c.setting} data-cannot={c.setting}><span className="font-mono text-ink">{c.key}</span> cannot be tested here. {c.cannotStart}</p>)}
        </div>
      </fieldset>
      {line && (
        <fieldset>
          <legend className="mb-2 text-xl font-bold">What should go wrong?</legend>
          {line.failures.map((f) => (
            <Option key={f.failure} name="failure" value={f.failure} checked={f.failure === failure} onChoose={() => changed(() => setFailure(f.failure))}>
              <strong>{f.title}</strong><span className="block max-w-[42rem] text-soft">{f.whatHappens}</span>
            </Option>
          ))}
        </fieldset>
      )}
      {chosen && (
        <fieldset>
          <legend className="mb-2 text-xl font-bold">How thorough?</legend>
          <Option name="kind" value="quick" checked={kind === "quick"} onChoose={() => changed(() => setKind("quick"))}>
            <strong>Quick look, {minutes(chosen.quickSeconds)}</strong><span className="block text-soft">One round. You see a difference, but never a verdict, because one round can be luck.</span>
          </Option>
          <Option name="kind" value="full" checked={kind === "full"} onChoose={() => changed(() => setKind("full"))}>
            <strong>Full test, {minutes(chosen.fullSeconds)}</strong><span className="block text-soft">Ten rounds and a verdict. Each round has two copies with the line and one without it. Keep the laptop plugged in and quiet.</span>
          </Option>
        </fieldset>
      )}
      <div>
        <Button type="submit" disabled={!chosen || busy || full}>{kind === "quick" || !chosen ? "Start the quick look" : "Start the full test"}</Button>
        {!line && <p className="mt-2 text-soft">Choose a line first.</p>}
        {full && <p className="mt-2">The queue is full. Wait for a test to end, or remove one.</p>}
        {problem && <p role="alert" className="mt-3 border-l-4 border-ink pl-4">{problem}</p>}
      </div>
    </form>
  );
}

const Name = ({ t }: { t: TestSummary }) => <a href={`#/test/${t.id}`}><span className="font-mono">{t.key}</span>, {FAILURE_NAMES[t.failure]}</a>;

export function outcome(t: TestSummary): ReactNode {
  if (t.verdict) return <VerdictMark verdict={t.verdict} />;
  return { waiting: "Waiting", running: t.cancelling ? "Being cancelled" : "Running", finished: "Finished, no verdict", cancelled: "Cancelled", interrupted: "Interrupted", failed: "Failed" }[t.state];
}

export function TestsPage({ project = SHOP }: { project?: string }) {
  const { loaded, lost, retry } = useLive<TestsAnswer>(`tests?project=${project}`, 2000);
  const isShop = project === SHOP;
  return (
    <Show loaded={loaded} retry={retry}>
      {({ project: about, problem, choices, tests, workerOn, maxOpen }) => {
        const open = tests.filter((t) => t.state === "waiting" || t.state === "running").sort((a, b) => a.id - b.id);
        const past = tests.filter((t) => !open.includes(t)).sort((a, b) => b.id - a.id);
        return (
          <article className="bg-sheet px-4 py-8 sm:px-10 sm:py-12">
            <LostBox lost={lost} />
            <h1 tabIndex={-1} className="mb-5 text-4xl sm:text-5xl">Test a line yourself</h1>
            <p className="mb-10 max-w-[44rem]">Each test runs in temporary copies of {isShop ? "the shop" : about.title} on this laptop, which are deleted afterwards. {isShop ? "The original verdicts stay as they are." : "They cannot reach the internet."}</p>
            {problem && <div className="mb-10"><ProblemBox problem={problem} /></div>}
            <StartForm project={project} choices={choices} full={open.length >= maxOpen} />
            <section className="mb-14">
              <h2 className="mb-3 text-2xl">Queue</h2>
              {!workerOn && <div className="mb-4"><WorkerOff /></div>}
              {open.length === 0 ? <p className="text-soft">No test is running or waiting.</p> : (
                <ol data-queue>
                  {open.map((t) => (
                    <li key={t.id} className="border-t border-line py-4" data-id={t.id}>
                      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
                        <div><Name t={t} /><span className="block text-soft">{KIND[t.kind]}, {minutes(t.estimatedSeconds)}. {outcome(t)}.{t.project !== project && ` Project: ${t.projectTitle}.`}</span></div>
                        {!t.cancelling && <CancelButton test={t} onDone={retry}>{t.state === "running" ? "Cancel test" : "Remove"}</CancelButton>}
                      </div>
                      {t.problem && <div className="mt-3"><ProblemBox problem={t.problem} /></div>}
                    </li>
                  ))}
                </ol>
              )}
            </section>
            <section>
              <h2 className="mb-3 text-2xl">History</h2>
              {past.length === 0 ? <p className="text-soft">Tests that are over will be listed here.</p> : (
                <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="History of tests">
                  <table className="data-table" data-table="history">
                    <thead><tr><th scope="col">Test</th><th scope="col">Kind</th><th scope="col">Result</th><th scope="col">Asked for</th></tr></thead>
                    <tbody>{past.map((t) => <tr key={t.id} data-id={t.id}><td><Name t={t} />{t.development && <span className="block text-soft" data-development>Development test</span>}</td><td>{KIND[t.kind]}</td><td>{outcome(t)}<span className="block"><OutOfDate changes={t.outdated} short /></span></td><td>{moment(t.createdAt)}</td></tr>)}</tbody>
                  </table>
                </div>
              )}
            </section>
          </article>
        );
      }}
    </Show>
  );
}
