import type { Failure, Freshness, Shown } from "../../api/src/types.ts";

export const WORDS: Record<Shown, { word: string; pen: string; meaning: string }> = {
  "NEEDED": { word: "Needed", pen: "pen-needed", meaning: "Without the line, things got clearly worse in at least 9 of 10 rounds." },
  "NO EFFECT FOUND": { word: "No effect found", pen: "pen-noeffect", meaning: "The line was really put to use, and removing it changed nothing we could measure." },
  "UNPROVEN": { word: "Unproven", pen: "pen-unproven", meaning: "We do not know. The results were mixed, or the line was not tested." },
  "BATCHES DISAGREE": { word: "Batches disagree", pen: "pen-disagree", meaning: "Two batches gave different verdicts, so we do not choose one." },
};
export const FAILURE_NAMES: Record<Failure, string> = { gentle: "gentle removal", crash: "crash", freeze: "freeze", stall: "database stall" };
export const FAILURE_WORDS: Record<Failure, string> = { gentle: "Gentle removal", crash: "Crash", freeze: "Freeze", stall: "Database stall" };

const SHAPES: Record<Shown, string> = {
  "NEEDED": "M10 4.5v7M10 15.2v.1",
  "NO EFFECT FOUND": "M6 8h8M6 12h8",
  "UNPROVEN": "M7.4 7.6a2.7 2.7 0 1 1 3.9 2.5c-.9.5-1.3 1-1.3 2M10 15.2v.1",
  "BATCHES DISAGREE": "M6 8h8M6 12h8M12.5 5l-5 10",
};
export function VerdictIcon({ verdict, size = 20 }: { verdict: Shown; size?: number }) {
  return (
    <svg viewBox="0 0 20 20" width={size} height={size} aria-hidden="true" className={`${WORDS[verdict].pen} shrink-0`}>
      <circle cx="10" cy="10" r="10" fill="var(--pen-ink)" />
      <path d={SHAPES[verdict]} fill="none" stroke="var(--sheet)" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Always an icon and a word, never colour alone. */
export function VerdictMark({ verdict, big = false }: { verdict: Shown; big?: boolean }) {
  return (
    <span className={`${WORDS[verdict].pen} text-pen-ink inline-flex items-center font-bold ${big ? "gap-3 bg-pen px-4 py-2 text-2xl sm:text-3xl" : "gap-2"}`}>
      <VerdictIcon verdict={verdict} size={big ? 30 : 18} />
      <span className="word">{WORDS[verdict].word}</span>
    </span>
  );
}

export const ControlLabel = () => <span className="text-sm text-soft">Used to test ConfigJury itself</span>;

/** A verdict is about the app as it was then. If the app changed, the line should be tested again. If only our rules are newer, that is no fault of the verdict. */
export function AgeMark({ of, short = false, newer = null }: { of: Freshness; short?: boolean; newer?: string | null }) {
  if (of.outdated.length === 0) return null;
  if (of.earlierRules !== null) {
    const text = `Judged by earlier rules (version ${of.earlierRules})`;
    return short ? <span className="text-soft" data-earlier-rules>{text}</span> : (
      <p className="max-w-[46rem] text-soft" data-earlier-rules>{text}. The app and the tested settings are still the same. {newer ?? "The verdict stays as it was given."}</p>
    );
  }
  const text = newer ? "Out of date" : "Out of date, test again";
  return short ? <span className="font-bold" data-outdated>{text}</span> : (
    <div className="max-w-[46rem] border-l-4 border-ink pl-4" data-outdated>
      <p className="font-bold">{text}</p>
      <p>Changed since this test: {of.outdated.join("; ")}. {newer ?? "The verdict stays here, but it is about an older version."}</p>
    </div>
  );
}
