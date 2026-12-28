import type { Shown } from "../../api/src/types.ts";
import { VerdictMark, WORDS } from "./verdict.tsx";

const STEPS: [string, string][] = [
  ["Make two copies of a small shop", "They are the same, except that one copy is missing a single line of its settings. Both are temporary."],
  ["Send visitors", "A program opens pages and places orders, 20 times per second, in one copy after the other."],
  ["Break something", "We stop a running copy of the app, freeze it, or block the database, at the same moment for both."],
  ["Count what went wrong", "How many requests failed or took longer than half a second? Did everything work again before the end?"],
  ["Do it again", "One result can be luck. So there are ten rounds, each at another moment, and then the whole experiment a second time."],
  ["Apply the rules", "The rules for a verdict were written down before the tests. Nobody could bend them to fit the results."],
];

export function HowPage() {
  return (
    <article className="bg-sheet px-4 py-8 sm:px-10 sm:py-12">
      <h1 tabIndex={-1} className="mb-5 text-4xl sm:text-5xl">How it works</h1>
      <p className="mb-10 max-w-[42rem] text-lg">
        An app that runs on many computers has a settings file. Some lines keep it alive on a bad day. Others were added once and forgotten.
        They look the same. To tell them apart, take one away and see what happens on a bad day.
      </p>
      <h2 className="mb-5 text-2xl">One experiment, step by step</h2>
      <ol className="mb-14 grid gap-x-12 gap-y-6 md:grid-cols-2">
        {STEPS.map(([title, text], i) => (
          <li key={title} className="grid grid-cols-[2rem_1fr]"><span className="text-xl font-bold text-soft" aria-hidden="true">{i + 1}</span><div><h3 className="text-lg">{title}</h3><p>{text}</p></div></li>
        ))}
      </ol>
      <h2 className="mb-5 text-2xl">What the verdicts mean</h2>
      <dl className="mb-14 max-w-[46rem] space-y-5">
        {(["NEEDED", "NO EFFECT FOUND", "UNPROVEN"] as Shown[]).map((v) => (
          <div key={v}><dt className="mb-1"><VerdictMark verdict={v} /></dt><dd>{WORDS[v].meaning}{v === "NO EFFECT FOUND" && " It does not mean that the line can be deleted. Another failure might still need it."}</dd></div>
        ))}
      </dl>
      <h2 className="mb-3 text-2xl">How much is only luck?</h2>
      <p className="mb-14 max-w-[42rem]">
        Even two identical copies never behave exactly the same. So in every newer test, each round has a second copy with the line. If those
        two identical copies clearly differ in two rounds, the verdict is Unproven. One such round is allowed only if the line’s effect was much bigger
        than that difference in all other rounds. If the laptop itself was busy, the round is done again once, and the repeat counts, whatever it shows. We keep that answer, also when it is not the one we hoped for.
      </p>
      <h2 className="mb-3 text-2xl">Who tests the tester?</h2>
      <p className="mb-14 max-w-[42rem]">
        Two lines were added on purpose. One is known to matter, and the other is known to do nothing. The code that gives the verdicts
        does not know which is which. It got both right. If it had not, you could not trust the rest. They are labelled “Used to test ConfigJury itself”.
      </p>
      <h2 className="mb-3 text-2xl">Words you will meet</h2>
      <dl className="max-w-[46rem] space-y-3">
        {[
          ["Copy", "The same app, running several times at once. If one stops, the others carry on."],
          ["Request", "One thing a visitor asks for, such as a page or an order."],
          ["Normal copy", "The untouched shop that everything is compared with."],
          ["Round", "Each version is tested once, with the failure at the same moment."],
          ["Batch", "A complete experiment of 80 tests, which takes about two and a half hours."],
          ["Noisy", "The laptop’s disk or processor was very busy for some seconds of a test. In older tests the result counts, but it is marked. In newer full tests the round is done again once."],
          ["Slipped", "A regular health check came one turn earlier than planned. The result counts, but it is marked."],
        ].map(([word, meaning]) => <div key={word}><dt className="inline font-bold">{word}: </dt><dd className="inline">{meaning}</dd></div>)}
      </dl>
    </article>
  );
}
