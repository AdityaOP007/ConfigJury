import type { ReactNode } from "react";
import type { BatchesAnswer, BatchSummary } from "../../api/src/types.ts";
import { day, DEMO, moment, useData } from "./data.ts";
import { Message, Show } from "./states.tsx";

const Row = ({ name, children, wide = false }: { name: string; children: ReactNode; wide?: boolean }) => (
  <div className={wide ? "sm:col-span-2 lg:col-span-4" : ""}><dt className="text-sm text-soft">{name}</dt><dd className={wide ? "font-mono text-sm break-all" : ""} data-field={name}>{children}</dd></div>
);

function Batch({ b, n }: { b: BatchSummary; n: number }) {
  return (
    <li className="border-t border-line py-6" data-batch={b.id}>
      <h2 className="mb-4 text-xl">{b.phase ?? "Batch"}, batch {n}</h2>
      <dl className="grid gap-x-8 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
        <Row name="Started">{moment(b.startedAt)}</Row>
        <Row name="Seed">{b.seed}</Row>
        <Row name="Rules version">{b.rulesVersion}</Row>
        <Row name="Name">{b.id}</Row>
        <Row name="Valid runs">{b.valid} of {b.planned}</Row>
        <Row name="Noisy runs">{b.noisy}</Row>
        <Row name="Slipped runs">{b.slipped ?? "does not apply"}</Row>
        <Row name="Test orders that survived">{b.markersSurvived} of {b.runs}</Row>
        <Row name="Checksum of the rules" wide>{b.rulesChecksum}</Row>
        <Row name="Checksum of the whole test" wide>{b.testChecksum}</Row>
      </dl>
    </li>
  );
}

export function BatchesPage() {
  const { loaded, retry } = useData<BatchesAnswer>("batches");
  return (
    <Show loaded={loaded} retry={retry}>
      {({ batches }) => {
        const real = batches.filter((b) => b.kind === "verdict");
        const rest = batches.filter((b) => b.kind !== "verdict");
        if (batches.length === 0) return <Message title="There are no batches yet"><p>The database is on, but it is empty.</p></Message>;
        return (
          <article className="bg-sheet px-4 py-8 sm:px-10 sm:py-12">
            <h1 tabIndex={-1} className="mb-5 text-4xl sm:text-5xl">Batches</h1>
            <p className="mb-8 max-w-[44rem]">
              The original verdicts come from these experiments. The seed decides the random order of the runs. The checksums are fingerprints:
              if the rules, the shop or the test had changed by a single letter, they would be different.
              {DEMO ? " Later tests are on the page of their line or project." : <> Tests that were started from this website are on the page <a href="#/tests">Tests</a>.</>}
            </p>
            <ol>{real.map((b) => <Batch key={b.id} b={b} n={real.filter((o) => o.phase === b.phase && o.startedAt <= b.startedAt).length} />)}</ol>
            <details className="border-t border-line pt-6">
              <summary className="font-bold">Practice and early runs ({rest.length}), never used for a verdict</summary>
              <div className="mt-4 overflow-x-auto" tabIndex={0} role="region" aria-label="Practice and early runs">
                <table className="data-table" data-table="rest">
                  <thead><tr><th scope="col">Name</th><th scope="col">Date</th><th scope="col">Kind</th><th scope="col">Runs</th><th scope="col">Valid</th><th scope="col">Noisy</th></tr></thead>
                  <tbody>{rest.map((b) => (
                    <tr key={b.id} data-batch={b.id}><th scope="row" className="font-normal">{b.id}</th><td>{day(b.startedAt)}</td><td>{b.kind === "practice" ? "Practice" : "Single runs and trials"}</td><td>{b.runs}</td><td>{b.valid}</td><td>{b.noisy}</td></tr>
                  ))}</tbody>
                </table>
              </div>
            </details>
          </article>
        );
      }}
    </Show>
  );
}
