// The screens for everything that is not a result.
import type { ReactNode } from "react";
import type { Problem as ProblemAnswer } from "../../api/src/types.ts";
import type { Loaded } from "./data.ts";

export function Message({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mx-auto max-w-[38rem] bg-sheet p-6 sm:p-10">
      <h1 tabIndex={-1} className="mb-4 text-3xl">{title}</h1>
      <div className="space-y-4">{children}</div>
    </section>
  );
}
export const Command = ({ children }: { children: string }) => <pre className="overflow-x-auto bg-desk px-4 py-3 font-mono text-sm" tabIndex={0}>{children}</pre>;
const Retry = ({ retry }: { retry: () => void }) => (
  <button type="button" onClick={retry} className="cursor-pointer bg-ink px-5 py-2.5 font-bold text-sheet">Try again</button>
);

function Problem({ code, retry }: { code: Exclude<Loaded<never>, { state: "loading" | "ready" }>["code"]; retry: () => void }) {
  if (code === "not_found" || code === "bad_input") {
    return <Message title="This page does not exist"><p>There is nothing with this name.</p><p><a href="#/">See all settings</a></p></Message>;
  }
  if (code === "database_off" || code === "not_set_up") {
    const off = code === "database_off";
    return (
      <Message title={off ? "The database is off" : "There is no results database yet"}>
        <p>{off ? "The results are safe, but they cannot be read while their database is switched off. Start it:" : "This command makes one, with the saved results in it:"}</p>
        <Command>{off ? "docker start configjury-results-db" : "node scripts/saved-results.mjs load"}</Command>
        {!off && <><p>Then stop the website and start it again:</p><Command>pnpm run site</Command></>}
        <Retry retry={retry} />
        <p>Or look at the saved copy, which needs no database:</p>
        <Command>pnpm run site:demo</Command>
      </Message>
    );
  }
  if (code === "unreachable") {
    return (
      <Message title="The website’s server does not answer">
        <p>It may have been stopped. Start it again in the project folder:</p>
        <Command>pnpm run site</Command>
        <Retry retry={retry} />
      </Message>
    );
  }
  return (
    <Message title="The results could not be read">
      <p>The database answered, but something went wrong. The terminal that runs the website shows the reason.</p>
      <Retry retry={retry} />
    </Message>
  );
}

export function Show<T>({ loaded, retry, children }: { loaded: Loaded<T>; retry: () => void; children: (data: T) => ReactNode }) {
  if (loaded.state === "loading") return <p role="status" className="py-24 text-center text-soft">Reading the results…</p>;
  if (loaded.state === "error") return <Problem code={loaded.code} retry={retry} />;
  return children(loaded.data);
}

export const ProblemBox = ({ problem }: { problem: ProblemAnswer }) => (
  <div className="max-w-[44rem] border-l-4 border-ink pl-4" data-problem>
    <p>{problem.text}</p>
    {problem.command && <div className="mt-2"><Command>{problem.command}</Command></div>}
  </div>
);
