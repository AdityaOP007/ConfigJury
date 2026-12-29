// Prepares a draft pull request that removes the line. Nothing is created before the second button.
import { useState } from "react";
import type { Suggestion, SuggestionAnswer, SuggestionCheck } from "../../../api/src/types.ts";
import { useData } from "../data.ts";
import { post } from "./live.ts";
import { Button } from "./parts.tsx";

const Reasons = ({ list }: { list: string[] }) => <ul className="mt-2 max-w-[44rem] list-disc space-y-1 pl-5" data-reasons>{list.map((r) => <li key={r}>{r}</li>)}</ul>;

function Preview({ s }: { s: Suggestion }) {
  return (
    <div className="space-y-5" data-preview>
      <p className="font-bold">Nothing has been created yet. This is exactly what would be:</p>
      <dl className="space-y-1">
        {([["Repository", s.repository], ["New branch", s.branch], ["Into", s.base], ["File", s.file], ["Title", s.title]] as const).map(([k, v]) => <div key={k}><dt className="inline text-soft">{k}: </dt><dd className="inline break-all" data-field={k}>{v}</dd></div>)}
      </dl>
      <div className="overflow-x-auto bg-desk py-3 font-mono text-sm" tabIndex={0} role="region" aria-label="The change">
        {s.diff.map((d) => <div key={d.line} className={`px-4 whitespace-pre ${d.sign === "-" ? "font-bold line-through" : ""}`} data-sign={d.sign}>{d.sign === "-" && <span className="sr-only">Removed: </span>}{`${d.sign} ${d.text}`}</div>)}
      </div>
      <div>
        <p className="mb-2 font-bold">Description</p>
        <pre className="max-h-[32rem] overflow-auto bg-desk p-4 font-mono text-sm whitespace-pre-wrap" tabIndex={0} role="region" aria-label="Description" data-body>{s.body}</pre>
      </div>
    </div>
  );
}

export function SuggestPart({ project, setting }: { project: string; setting: string }) {
  const { loaded } = useData<SuggestionCheck>(`suggestions/${project}/${setting}`);
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<SuggestionAnswer | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [made, setMade] = useState<{ url: string; number: number } | null>(null);
  if (loaded.state !== "ready") return null;

  const prepare = async () => {
    setBusy(true); setProblem(null);
    const a = await post<SuggestionAnswer>("suggestions/preview", { project, setting });
    setBusy(false);
    if ("problem" in a) setProblem(a.problem); else setAnswer(a);
  };
  const create = async (id: string) => {
    setBusy(true); setProblem(null);
    const a = await post<{ url: string; number: number }>("suggestions/create", { project, setting, id });
    setBusy(false);
    // After a refusal the old preview is worth nothing any more.
    if ("problem" in a) { setProblem(a.problem); setAnswer(null); } else setMade(a);
  };
  return (
    <section className="mb-14 border-t border-line pt-8" data-suggest>
      <h2 className="mb-3 text-2xl">Suggest removing this line</h2>
      {made ? <p role="status" data-made>The draft was created: <a href={made.url} target="_blank" rel="noreferrer">pull request {made.number} on GitHub</a>. ConfigJury never merges it. That is your decision.</p>
        : !loaded.data.possible ? <div data-not-possible><p>ConfigJury does not suggest it now:</p><Reasons list={loaded.data.reasons} /></div>
        : answer?.possible ? (
          <>
            <Preview s={answer.suggestion} />
            <div className="mt-6 flex flex-wrap gap-3">
              <Button onClick={() => void create(answer.suggestion.id)} disabled={busy}>{busy ? "Creating…" : "Create this draft on GitHub"}</Button>
              <Button quiet onClick={() => setAnswer(null)} disabled={busy}>Do not create it</Button>
            </div>
          </>
        ) : (
          <>
            <p className="mb-4 max-w-[44rem]">No effect found does not prove that the line can go. But you can prepare a draft pull request with the evidence and its limits, and let people decide. It uses your GitHub command line login. You see everything first.</p>
            <Button onClick={() => void prepare()} disabled={busy}>{busy ? "Checking…" : "Prepare a draft pull request"}</Button>
            {answer && !answer.possible && <div className="mt-4" role="alert"><p>It cannot be suggested:</p><Reasons list={answer.reasons} /></div>}
          </>
        )}
      {problem && <p role="alert" className="mt-4 max-w-[44rem] border-l-4 border-ink pl-4">{problem}</p>}
    </section>
  );
}
