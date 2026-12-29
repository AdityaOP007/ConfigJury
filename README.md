

https://github.com/user-attachments/assets/50429070-1f83-4fc6-ad4e-176ce21d34c7




# ConfigJury: do we still need this line?

Kubernetes settings files grow for years, and nobody dares to delete anything. ConfigJury finds out by experiment
which lines still matter. It removes **one line** from a temporary copy of your app, sends visitors to it, breaks something
on purpose, and compares it with untouched copies. Then it gives a verdict, by rules that were written down before the test.

![The main page: a settings file, with a verdict beside each tested line](docs/main-page.png)

**Demo:** not online yet. You can open it on your own computer in about a minute, see below.

## Quick start

**Only look at the saved results** (Node.js 22.18 or newer, and pnpm):

```
git clone https://github.com/AdityaOP007/ConfigJury.git configjury
cd configjury
pnpm install
pnpm run site:demo      # then open http://127.0.0.1:4171
```

**Run a first test yourself.** Linux only. You also need Docker (running), kubectl, kind and Helm:

```
pnpm run setup                         # a cluster of its own, named "configjury"
node scripts/saved-results.mjs load    # a small results database, with our saved results
pnpm run app check sample-shop         # about 5 minutes: proves that the shop can be tested here
pnpm run site                          # then open http://127.0.0.1:4170
```

On the page **Tests**, choose a line and a failure, and start a quick look (about 3 minutes). It shows one round and gives
no verdict, because one round can be luck. A full test has ten rounds and takes 40 to 80 minutes.

If something fails strangely right after `pnpm install`, run it once more: pnpm does not report every lost download.
We [tried these steps from a fresh clone](docs/FRESH-CLONE.md) and wrote down every problem.

To delete everything again, see [Remove everything](docs/DETAILS.md#remove-everything).

## How a verdict is made

Each round uses three temporary copies of the app: two with the line, and one without it. All get the same visitors
(20 requests per second) and the same failure at the same moment. We count the requests that failed or took longer than half a second.

| Verdict | Meaning |
| --- | --- |
| **NEEDED** | Without the line, things got clearly worse than in both normal copies, in at least 9 of 10 rounds. |
| **NO EFFECT FOUND** | The line was really put to use, and removing it changed nothing we could measure. This does **not** prove that the line can go. |
| **UNPROVEN** | We do not know. The results were mixed, or the test was too unsteady. |

The second copy with the line shows how much is only luck. If the two identical copies clearly differ in two rounds, the verdict is
UNPROVEN. One such round is survived only if the line's effect was at least three times as big in all other rounds. If the laptop's disk or
CPU was busy, the round is done again once, and the repeat counts, whatever it shows. The failures are a gentle removal, a crash, a freeze, and for the sample shop a
database stall. All rules and limits are in [version 4 of the rules](runner/VERDICT-RULES-V4.md).

**Version 4 was written after we saw the results of version 3**, because version 3 lost clear answers to a single unsteady round. So it could
be a rule made to fit. Against that, it was frozen before any new run, it is tested only on new runs, and the program refuses to judge an
old test by it. The old results below keep their old verdicts.

A verdict is about the app as it was. If the image, the chart or the tested settings change,
the website marks it **Out of date, test again**, and says what changed. If only our rules are newer, it says **Judged by earlier rules**,
and the old verdict stays as it was given. A suggestion on GitHub needs a verdict by the current rules.

![The results of podinfo: two verdicts, each marked "Judged by earlier rules (version 3)"](docs/earlier-rules.png)

## Real results

**First, the weak point: ConfigJury cannot yet reliably confirm "no effect" after a crash.** To test ConfigJury itself, we remove a line that surely
does nothing, the unused control. Since each round has a second normal copy (rules versions 3 and 4), its three crash tests all ended UNPROVEN, and
never with the expected NO EFFECT FOUND. Only the older rules version 1, without that second copy, gave the expected answer, in two crash tests.
Each NO EFFECT FOUND in the tables below is from a database stall, not from a crash.

### By version 3 of the rules

Three apps, on 26 and 27 December 2026. Each verdict comes from 30 runs. "Extra" is how many more
requests were affected without the line, from the best to the worst of the 10 rounds, out of 1200 to 2600 per run.

| App | Line | Failure | Extra | Verdict |
| --- | --- | --- | --- | --- |
| Sample shop | `DB_POOL_SIZE` | database stall | -32 to 19 | **NO EFFECT FOUND** |
| Sample shop | `REQUEST_TIMEOUT_MS` | database stall | -11 to 15 | **NO EFFECT FOUND** |
| Sample shop | liveness probe | freeze | -10 to 8 | **NEEDED**: the frozen copy never came back |
| Sample shop | readiness probe | freeze | 274 to 347 | **NEEDED** |
| Sample shop | `replicas` | crash | 22 to 34 | **UNPROVEN**: too noisy |
| Sample shop | control: unused setting | crash | -2 to 72 | **UNPROVEN**: mixed results |
| Sample shop | control: orders enabled | crash | 522 to 541 | **UNPROVEN**: too noisy |
| [podinfo](https://github.com/stefanprodan/podinfo) | readiness probe | freeze | 161 to 256 | **NEEDED** |
| podinfo | `replicas` | crash | 21 to 232 | **NEEDED** |
| ForgeFlow service | readiness probe | freeze | 132 to 213 | **NEEDED** |
| ForgeFlow service | `replicas` | crash | 121 to 133 | **NEEDED** |

`DB_POOL_SIZE` and `REQUEST_TIMEOUT_MS` repeat the app's own defaults, so removing them changes nothing.

**Why `replicas` is UNPROVEN in the shop.** Without the line, all 10 rounds were clearly worse. But in round 1 the two identical
copies had 0 and 10 affected requests, and that gap reaches the limit of 10. The rules then say: too noisy, no verdict. We did not change the
rule, because a rule that is changed after seeing the result proves nothing. We also did not repeat the test until it fit.

**Both controls are UNPROVEN too.** They are two lines with a known answer, to test ConfigJury itself. In an earlier phase both got the right
verdict twice. This time one run in each test was very different from its neighbours, and that was enough to lose the verdict. The probable cause is a
busy disk: both runs were marked for it, but we cannot prove it. No wrong verdict was given. [All rounds and the details](runner/REPORT-5B.md).

### By version 4 of the rules

Five new tests of a crash in the sample shop, on 28 and 29 December 2026. **None gave a wrong verdict, but only one gave an answer.**

| Line | Extra | Rounds done again | Verdict |
| --- | --- | --- | --- |
| control: unused setting | -6 to 4 | 4 | **UNPROVEN**: laptop too busy |
| control: orders enabled | 534 to 540 | 1 | **NEEDED**, as expected |
| control: unused setting, again | -53 to 8 | 6 | **UNPROVEN**: laptop too busy |
| control: orders enabled, again | 482 to 544 | 5 | **UNPROVEN**: laptop too busy |
| `replicas` | 23 to 56 | 5 | **UNPROVEN**: laptop too busy |

At most 3 rounds may be done again because of a busy disk or CPU. For `replicas`, all 10 rounds were clearly worse without the line, but we wrote that
limit down before the test, so it counts. The unused control did not get its expected NO EFFECT FOUND.

One more test followed, of `DB_POOL_SIZE` in a database stall: **NO EFFECT FOUND**, with -11 to 1 extra requests and 1 round done again.
This is the same answer as by version 3. [All rounds and the details](runner/REPORT-V4.md).

## Suggest the change on GitHub

For an up-to-date NO EFFECT FOUND, ConfigJury can prepare a **draft pull request** that deletes the line from your values file:
with a button on the website, or `pnpm run app suggest sample-shop db-pool-size`. The description has the evidence and what the test does not show.
You see the exact change and text first, and it is created only after you confirm. ConfigJury never merges it.
It uses your own GitHub command line login (`gh`) and never sees the token. It refuses controls and lines that look like security settings
or passwords, by their names. That is a safety net and no proof, so read the change.

## Test your own app

```
pnpm run app init my-app --chart ../my-app/chart   # suggests projects/my-app/configjury.yaml
pnpm run app check my-app                          # proves that it can be tested
```

[The guide](projects/README.md) explains each step. Only test apps that you trust, and only with test data. Test copies have
[no internet](projects/README.md#the-internet-block), so they cannot charge a card or send an email.

## Known limits

- **Linux only.** The failures work on processes of the cluster's node.
- **One laptop, light load, one cluster node.** A line can matter with more traffic, on several machines, or in a failure that we do not cause.
- **Four failures.** Slow networks, full disks and lost nodes are not among them. Memory and CPU limits cannot be tested yet.
- **One line at a time.** Two lines that replace each other can both look unnecessary.
- **"No effect" after a crash is not reliably confirmed yet.** See the start of [Real results](#real-results).
- **Crash tests need a quiet computer.** On this laptop, 4 of the 5 crash tests by version 4 ended UNPROVEN. In all four, more than 3 rounds had to
  be done again because the disk or CPU was busy, and that alone was enough for UNPROVEN. Use a computer that does nothing else.

## Similar tools

Read in their own documentation in December 2026. They answer other questions, and work well together with this one.

| Tool | What it does | What ConfigJury does instead |
| --- | --- | --- |
| [Goldilocks](https://github.com/FairwindsOps/goldilocks), [KRR](https://github.com/robusta-dev/krr) | Recommend values for CPU and memory, from measured use | Asks whether a line matters at all, mostly for other settings |
| [Polaris](https://github.com/FairwindsOps/polaris), [KubeLinter](https://github.com/stackrox/kube-linter) | Check YAML against best practices and policies | Runs the app and measures. It knows no best practices |
| [Popeye](https://github.com/derailed/popeye) | Scans a live cluster for misconfigurations and stale resources, read-only | Tests in temporary copies, never in the live app |
| [Chaos Mesh](https://chaos-mesh.org/docs/), [LitmusChaos](https://docs.litmuschaos.io/) | Cause many kinds of failures in a cluster, with checks of the app's health | Has only four failures, but compares the app with and without one line |
| [Krkn](https://github.com/krkn-chaos/krkn), [ChaosEater](https://arxiv.org/abs/2501.11107) (research) | Test resilience. ChaosEater uses language models to run the whole cycle and improve the app | Looks for lines without effect, with fixed rules and no language model |

If you need sizes for CPU and memory, use the first row. If you need many kinds of failures, use Chaos Mesh or LitmusChaos.

## More

[Daily use and all commands](docs/DETAILS.md) · [Runner](runner/README.md) · [Website](web/README.md) · [API](api/README.md) · [Sample app](sample-app/README.md) · [Video script](docs/VIDEO-SCRIPT.md)

Reports: [Phase 1](experiments/phase-1/REPORT.md) · [2](runner/REPORT.md) · [3A](runner/REPORT-3A.md) · [3B](runner/REPORT-3B.md) · [5A](runner/REPORT-5A.md) · [5B](runner/REPORT-5B.md) · [Rules version 4](runner/REPORT-V4.md)

Licence: [Apache 2.0](LICENSE)
