# Demo video: script for 2 minutes

Everything shown and said is a real, saved result. Record the demo (`pnpm run site:demo`), so nothing has to run live.
About 240 spoken words. Choose **Sample shop** at the top right before you start.

| Time | On the screen | Say |
| --- | --- | --- |
| 0:00 | Main page, the title | Kubernetes settings files grow for years, and nobody dares to delete anything. ConfigJury asks one question: do we still need this line? |
| 0:12 | Scroll slowly through the settings file | It removes one line from a temporary copy of the app, sends visitors to it, and breaks something on purpose. Then it compares it with two untouched copies, ten times. |
| 0:28 | Click `readinessProbe`, then its newest test. Show the chart | This is the readiness probe. We froze one copy of a small test shop. Without this line, at least 274 more requests failed or were slow, in every round. Verdict: needed. |
| 0:46 | Back, click `dbPoolSize`, then its newest test | This is the database pool size. We blocked the database, and removing the line made no clear difference in any round. The reason is simple: the line repeats the app's own default. Verdict: no effect found. That is not proof that the line can go, so a person decides. |
| 1:06 | Terminal: `pnpm run app suggest sample-shop db-pool-size`. Stop at the preview | For such a line, ConfigJury can prepare a draft pull request. It shows the exact change first, and it never merges. |
| 1:20 | Back in the demo: `replicas`, then its newest test. Point at round 1 | And this one is my favourite. Without this line, all ten rounds were worse. But in round one, the two identical copies differed by ten requests, which is our limit for noise. So the verdict is: unproven. I did not change the rule to get a nicer answer. |
| 1:40 | Project list: choose podinfo, open one test | It also works with other apps, such as podinfo. There, both tested lines were needed. |
| 1:49 | The results table in the README | It has limits: one laptop, light load, four kinds of failures, and a busy disk can cost a verdict. The code and all results are on GitHub. |

## Before recording

- The terminal step only works on your computer, not in the demo, and only while the verdict is up to date and the line is still in the file.
  Without it, show the draft pull request on GitHub.
- Do not show your terminal history, your email address or other browser tabs.
- If results change, change the numbers here too. Where they come from: [Phase 5A](../runner/REPORT-5A.md), [Phase 5B](../runner/REPORT-5B.md).
