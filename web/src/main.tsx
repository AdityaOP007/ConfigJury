import { StrictMode, useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { TESTS_LINK, testsPage } from "#tests";
import type { SettingsAnswer } from "../../api/src/types.ts";
import { BatchesPage } from "./BatchesPage.tsx";
import { day, DEMO, SHOP, useData } from "./data.ts";
import { ProjectPage, ProjectPicker, ResultPage } from "./ProjectPage.tsx";
import { HowPage } from "./HowPage.tsx";
import { SettingPage } from "./SettingPage.tsx";
import { SettingsPage } from "./SettingsPage.tsx";
import { Message } from "./states.tsx";
import "./style.css";

const LINKS: [string, string][] = [["#/", "Settings"], ["#/how", "How it works"], ["#/batches", "Batches"], ...TESTS_LINK];

/** The other projects have pages of their own. The sample shop keeps its links. */
function linksFor(route: string): [string, string][] {
  const project = /^\/project\/([a-z0-9-]+)/.exec(route)?.[1];
  return !project || project === SHOP ? LINKS : [[`#/project/${project}`, "Results"], ...(DEMO ? [] : [[`#/project/${project}/tests`, "Tests"] as [string, string]]), ["#/how", "How it works"]];
}

/** The results of one project. The demo has these too. */
function projectPage(route: string): { title: string; page: ReactNode } | null {
  const [, project, batch] = /^\/project\/([a-z0-9-]+)(?:\/result\/([\w-]+))?$/.exec(route) ?? [];
  if (!project) return null;
  return batch ? { title: "One test", page: <ResultPage key={batch} project={project} batch={batch} /> } : { title: project, page: <ProjectPage key={project} name={project} /> };
}

function DemoBanner() {
  const { loaded } = useData<SettingsAnswer>("settings");
  const dates = loaded.state === "ready" && loaded.data.testedFrom ? ` from ${day(loaded.data.testedFrom)} to ${day(loaded.data.savedTo ?? loaded.data.testedTo)}` : "";
  return <aside aria-label="About this copy" className="demo-banner bg-ink px-4 py-2 text-center text-sm text-sheet"><strong>Saved results{dates}.</strong> This is a copy. Nothing here is live.</aside>;
}

function App() {
  // The page is in the part after "#", so the demo works on any simple file host.
  const [route, setRoute] = useState(() => location.hash.slice(1) || "/");
  useEffect(() => {
    const change = () => setRoute(location.hash.slice(1) || "/");
    addEventListener("hashchange", change);
    return () => removeEventListener("hashchange", change);
  }, []);

  const setting = /^\/setting\/([a-z0-9-]+)$/.exec(route)?.[1];
  const tests = testsPage(route) ?? projectPage(route);
  const title = setting ?? tests?.title ?? LINKS.find(([href]) => href === `#${route}`)?.[1] ?? "Not found";
  const [first, setFirst] = useState(true);
  useEffect(() => {
    document.title = route === "/" ? "ConfigJury: do we still need this line?" : `${title} | ConfigJury`;
    if (first) return setFirst(false);
    scrollTo(0, 0);
    // The heading may appear a moment later, after the data. Then the focus follows it.
    const focus = () => { const h1 = document.querySelector("h1"); h1?.focus({ preventScroll: true }); return h1 !== null; };
    if (focus()) return;
    const watcher = new MutationObserver(() => { if (focus()) watcher.disconnect(); });
    watcher.observe(document.getElementById("root")!, { childList: true, subtree: true });
    return () => watcher.disconnect();
  }, [route]);

  return (
    <>
      <a href="#main" onClick={(e) => { e.preventDefault(); document.getElementById("main")!.focus(); }}
        className="absolute left-2 top-2 z-10 -translate-y-20 bg-ink px-4 py-2 text-sheet focus:translate-y-0">Skip to the content</a>
      {DEMO && <DemoBanner />}
      <header className="mx-auto flex max-w-[72rem] flex-wrap items-baseline gap-x-10 gap-y-2 px-4 py-6 sm:px-8">
        <a href="#/" className="text-xl font-bold no-underline">ConfigJury</a>
        <nav aria-label="Main">
          <ul className="flex flex-wrap gap-x-6 gap-y-1">
            {linksFor(route).map(([href, name]) => {
              const here = href === `#${route}` || (href === "#/" && setting !== undefined) || (href === "#/tests" && tests !== null && !/^\/project\//.test(route)) || (href.startsWith("#/project/") && !href.endsWith("/tests") && /\/(run|result)\//.test(route) && !route.startsWith("/project/sample-shop"));
              return <li key={href}><a href={href} aria-current={here ? "page" : undefined} className={here ? "font-bold decoration-[3px]" : "no-underline hover:underline"}>{name}</a></li>;
            })}
          </ul>
        </nav>
        <ProjectPicker route={route} />
        {DEMO && <a href="https://github.com/AdityaOP007/ConfigJury" target="_blank" rel="noopener noreferrer">View the code on GitHub<span className="sr-only"> (opens in a new tab)</span></a>}
      </header>
      <main id="main" tabIndex={-1} className="mx-auto max-w-[72rem] px-0 pt-4 pb-16 outline-none sm:px-8">
        {route === "/" ? <div className="px-4 sm:px-0"><SettingsPage /></div>
          : setting ? <SettingPage key={setting} name={setting} />
          : tests ? tests.page
          : route === "/how" ? <HowPage />
          : route === "/batches" ? <BatchesPage />
          : <Message title="This page does not exist"><p><a href="#/">See all settings</a></p></Message>}
      </main>
      <footer className="mx-auto max-w-[72rem] px-4 pb-12 text-sm text-soft sm:px-8">
        <p>{DEMO ? "These results were saved from the results database." : "The original results can only be read. Tests that you start here are saved separately and never change them."}</p>
      </footer>
    </>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
