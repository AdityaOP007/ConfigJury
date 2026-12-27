// Small pieces that the test pages share.
import { useState, type ReactNode } from "react";
import type { Failure, Problem, TestSummary } from "../../../api/src/types.ts";
import { SHOP } from "../data.ts";
import { Command } from "../states.tsx";
import { send } from "./live.ts";

export const KIND = { quick: "Quick look", full: "Full test" } as const;
export const FAILURE_NAMES: Record<Failure, string> = { gentle: "gentle removal", crash: "crash", freeze: "freeze", stall: "database stall" };
export const Button = ({ quiet = false, ...rest }: { quiet?: boolean; children: ReactNode; onClick?: () => void; disabled?: boolean; type?: "submit" | "button"; "aria-label"?: string }) => (
  <button type="button" {...rest} className={`cursor-pointer px-5 py-2.5 font-bold disabled:cursor-default disabled:opacity-60 ${quiet ? "border-2 border-ink" : "border-2 border-ink bg-ink text-sheet"}`} />
);

export const ProblemBox = ({ problem }: { problem: Problem }) => (
  <div className="max-w-[44rem] border-l-4 border-ink pl-4" data-problem>
    <p>{problem.text}</p>
    {problem.command && <div className="mt-2"><Command>{problem.command}</Command></div>}
  </div>
);
export const LostBox = ({ lost }: { lost: "unreachable" | "database_off" | null }) => (
  <div role="status">{lost && (
    <p className="mb-6 bg-ink px-4 py-3 text-sheet" data-lost>
      <strong>{lost === "database_off" ? "The results database does not answer." : "Connection lost."}</strong> A running test is not affected by this page. These numbers are the last ones we have. The page tries again every second.
    </p>
  )}</div>
);
export const WorkerOff = () => (
  <p className="max-w-[44rem] border-l-4 border-ink pl-4" data-worker-off>
    The worker, the program that runs the tests, is off. It normally starts again within a few seconds. Nothing in the queue is lost.
  </p>
);

export function CancelButton({ test, onDone, children }: { test: TestSummary; onDone: () => void; children: string }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const cancel = async () => {
    setBusy(true);
    const answer = await send(`tests/${test.id}/cancel`);
    setBusy(false);
    setProblem("problem" in answer ? answer.problem : null);
    setAsking(false);
    onDone();
  };
  return (
    <div>
      {!asking ? <Button quiet onClick={() => setAsking(true)} aria-label={`${children}: ${test.key}, test ${test.id}`}>{children}</Button> : (
        <div role="group" aria-label="Are you sure?" className="flex flex-wrap items-center gap-3">
          <span>{test.state === "running" ? "Stop it now? There will be no verdict." : "Remove it from the queue?"}</span>
          <Button onClick={() => void cancel()} disabled={busy}>Yes, {test.state === "running" ? "cancel" : "remove"}</Button>
          <Button quiet onClick={() => setAsking(false)}>No</Button>
        </div>
      )}
      {problem && <p role="alert" className="mt-2">{problem}</p>}
    </div>
  );
}

export const testsLink = (project: string) => (project === SHOP ? "#/tests" : `#/project/${project}/tests`);
