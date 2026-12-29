import type { CSSProperties } from "react";
import type { SettingsAnswer, SettingSummary, Shown } from "../../api/src/types.ts";
import { day, useData } from "./data.ts";
import { Message, Show } from "./states.tsx";
import { ControlLabel, FAILURE_NAMES, AgeMark, VerdictIcon, VerdictMark, WORDS } from "./verdict.tsx";

export function CodeLine({ n, text }: { n: number; text: string }) {
  const indent = /^ */.exec(text)![0].length;
  return (
    <span className="code-line" style={{ "--indent": `${indent + 2}ch` } as CSSProperties}>
      <span aria-hidden="true">{n}</span>
      <span className={/^\s*#/.test(text) ? "text-soft" : ""}>{text || " "}</span>
    </span>
  );
}

/** Up-to-date results of later tests, for a line whose original verdict is old. */
export const newest = (s: SettingSummary) => (s.current?.length ? `Newer ${s.current.length === 1 ? "test" : "tests"}: ${s.current.map((c) => `${FAILURE_NAMES[c.failure]}, ${WORDS[c.verdict].word.toLowerCase()}`).join("; ")}` : null);

function Marked({ setting: s, lines }: { setting: SettingSummary; lines: string[] }) {
  return (
    <a href={`#/setting/${s.name}`} className={`file-row marked ${WORDS[s.verdict].pen}`} data-setting={s.name}>
      <span>{lines.map((text, i) => <CodeLine key={i} n={s.firstLine + i} text={text} />)}</span>
      <span className="note">
        <span className="flex flex-wrap items-baseline gap-x-3">
          <span className="self-center"><VerdictMark verdict={s.verdict} /></span>
          <span className="text-[0.95rem]">{s.summary}</span>
        </span>
        {s.gone && <span className="block leading-tight" data-gone>Already removed from the file</span>}
        {s.outdated.length > 0 && <span className="block leading-tight"><AgeMark of={s} short newer={newest(s)} />{newest(s) && `. ${newest(s)}`}</span>}
        {s.control && <span className="block leading-tight"><ControlLabel /></span>}
        {(s.laterDiffers?.length ?? 0) > 0 && <span className="block leading-tight font-bold" data-differs>A later test says something else</span>}
      </span>
    </a>
  );
}

export function SettingsPage() {
  const { loaded, retry } = useData<SettingsAnswer>("settings");
  return (
    <Show loaded={loaded} retry={retry}>
      {({ file, settings, testedFrom, testedTo }) => {
        if (settings.length === 0) {
          return <Message title="There are no verdicts yet"><p>The database is on, but no finished batch is stored in it. This command runs one. It takes about two and a half hours:</p><pre className="overflow-x-auto bg-desk px-4 py-3 font-mono text-sm" tabIndex={0}>pnpm run experiment judge</pre></Message>;
        }
        const rows = [];
        for (let n = 1; n <= file.lines.length; n++) {
          const setting = settings.find((s) => s.firstLine === n);
          if (setting) {
            rows.push(<Marked key={n} setting={setting} lines={file.lines.slice(n - 1, setting.lastLine)} />);
            n = setting.lastLine;
          } else rows.push(<CodeLine key={n} n={n} text={file.lines[n - 1]!} />);
        }
        const count = (v: Shown) => settings.filter((s) => s.verdict === v).length;
        return (
          <>
            <div className="mb-10 max-w-[44rem]">
              <h1 tabIndex={-1} className="mb-5 text-4xl sm:text-6xl">Do we still need this line?</h1>
              <p className="text-lg sm:text-xl">
                Settings files grow for years, and nobody dares to delete anything. So we removed one line at a time from a small test shop,
                broke something on purpose, and compared it with an untouched copy. Choose a marked line to see what happened.
              </p>
            </div>
            <ul className="mb-4 flex flex-wrap gap-x-8 gap-y-2" aria-label="Verdicts">
              {(Object.keys(WORDS) as Shown[]).filter((v) => count(v) > 0).map((v) => (
                <li key={v} className="flex items-center gap-2" data-count={v}>
                  <VerdictIcon verdict={v} /> <span><strong>{count(v)}</strong> {WORDS[v].word}</span>
                </li>
              ))}
              <li className="text-soft">Lines without a mark were not tested.</li>
            </ul>
            {!file.sameAsTested && <p role="alert" className="mb-4 border-l-4 border-ink pl-4">This file has changed since the tests. The verdicts belong to the older version.</p>}
            {settings.some((s) => s.outdated.length > 0 && s.earlierRules === null) && <p className="mb-4 max-w-[46rem]">“Out of date” means: the app, its chart or the tested settings changed since that test. The old verdict stays visible.</p>}
            {settings.some((s) => s.earlierRules !== null) && <p className="mb-4 max-w-[46rem] text-soft">“Judged by earlier rules” means: only our rules are newer. The old verdict stays as it was given.</p>}
            <section className="bg-sheet py-4 sm:py-6" aria-label={`Settings file ${file.path}`}>
              <p className="mb-3 pr-4 pl-[3.25rem] font-mono text-sm text-soft">{file.path}</p>
              {rows}
            </section>
            <p className="mt-4 text-soft">Tested from {day(testedFrom)} to {day(testedTo)} on one laptop.</p>
          </>
        );
      }}
    </Show>
  );
}
