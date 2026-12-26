# Phase 3A: verdicts

Two batches of 80 runs, on 25 and 26 December 2026. The [rules](VERDICT-RULES.md) were
written before the first run and did not change.

## Verdicts

Both batches gave the same verdicts, for each failure and overall.

| Removed setting | Overall | Gentle removal | Sudden crash |
| --- | --- | --- | --- |
| `replicas` | **NEEDED** | UNPROVEN: worse in 4 of 10 rounds, in both batches | NEEDED: 10 of 10, in both batches |
| `CONTROL_ORDERS_ENABLED` | **NEEDED** | NEEDED: 10 of 10, in both batches | NEEDED: 10 of 10, in both batches |
| `CONTROL_UNUSED` | **NO EFFECT FOUND** | NO EFFECT FOUND: 0 of 10, in both batches | NO EFFECT FOUND: 0 of 10, in both batches |

- **The controls are right.** One setting is known to matter and one is known to do
  nothing. The tool got both right without knowing which is which.
- **`replicas` is needed because of crashes.** With 1 copy instead of 3, every crash
  affected 20 to 42 more requests than in the normal copy.
- **For a gentle removal, `replicas` depends on the moment.** Removing the pod at 0, 700,
  800 or 900 ms affected 20 to 87 requests. From 100 to 600 ms it affected none.
- **No marker order was lost** in any of the 160 runs.

## Every round

Affected requests (failed, or slower than 500 ms), of about 1800 per run. "1" and "2" are
the batches. In brackets: the difference from the normal copy of the same round and batch.
Bold: clearly worse, which means at least 10 more. \*: a noisy run.

### Gentle removal

| Moment (ms) | Normal: 1 | Normal: 2 | `replicas`: 1 | `replicas`: 2 | Orders control: 1 | Orders control: 2 | Unused control: 1 | Unused control: 2 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 0 | 0 | 0 | **20 (+20)** | **21 (+21)** | **540 (+540)** | **540 (+540)** | 0 (+0) | 0 (+0) |
| 100 | 0 | 0 | 0 (+0) | 0 (+0) | **540 (+540)** | **540 (+540)** | 0 (+0) | 0 (+0) |
| 200 | 0 | 0 | 0 (+0) | 0 (+0) | **540 (+540)** | **540 (+540)** | 0 (+0) | 0 (+0) |
| 300 | 0 | 0 | 0 (+0) | 0 (+0) | **540 (+540)** | **540 (+540)** | 0 (+0) | 0 (+0) |
| 400 | 0 | 0 | 0 (+0) | 0 (+0) | **540 (+540)** | **540 (+540)** | 0 (+0) | 0 (+0) |
| 500 | 0 | 0 | 0 (+0) | 0 (+0) \* | **540 (+540)** | **540 (+540)** | 0 (+0) | 0 (+0) |
| 600 | 0 | 0 | 0 (+0) | 0 (+0) | **540 (+540)** | **540 (+540)** | 0 (+0) | 0 (+0) |
| 700 | 0 \* | 0 | **87 (+87)** | **87 (+87)** | **540 (+540)** | **540 (+540)** | 0 (+0) | 0 (+0) |
| 800 | 0 | 0 | **85 (+85)** | **85 (+85)** | **540 (+540)** | **540 (+540)** | 0 (+0) | 0 (+0) |
| 900 | 0 | 0 | **21 (+21)** | **21 (+21)** | **540 (+540)** | **540 (+540)** | 0 (+0) | 0 (+0) |

### Sudden crash

| Moment (ms) | Normal: 1 | Normal: 2 | `replicas`: 1 | `replicas`: 2 | Orders control: 1 | Orders control: 2 | Unused control: 1 | Unused control: 2 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 0 | 0 | 1 | **42 (+42)** | **21 (+20)** | **548 (+548)** | **541 (+540)** | 0 (+0) | 0 (-1) |
| 100 | 5 | 2 | **40 (+35)** | **40 (+38)** | **543 (+538)** | **546 (+544)** | 7 (+2) | 7 (+5) |
| 200 | 5 | 7 | **38 (+33)** | **38 (+31)** | **540 (+535)** | **545 (+538)** | 6 (+1) | 2 (-5) |
| 300 | 5 | 6 | **36 (+31)** | **35 (+29)** | **546 (+541)** | **543 (+537)** \* | 4 (-1) | 4 (-2) |
| 400 | 5 | 4 | **34 (+29)** | **34 (+30)** | **543 (+538)** | **542 (+538)** | 3 (-2) | 3 (-1) |
| 500 | 3 | 7 | **32 (+29)** | **32 (+25)** | **542 (+539)** | **543 (+536)** | 1 (-2) | 4 (-3) |
| 600 | 3 | 4 | **30 (+27)** | **30 (+26)** | **544 (+541)** | **542 (+538)** | 2 (-1) | 3 (-1) |
| 700 | 3 | 4 | **28 (+25)** | **28 (+24)** | **542 (+539)** | **543 (+539)** | 4 (+1) | 1 (-3) |
| 800 | 2 | 2 | **26 (+24)** | **26 (+24)** | **542 (+540)** | **541 (+539)** | 3 (+1) | 1 (-1) |
| 900 | 0 | 0 | **24 (+24)** | **24 (+24)** | **541 (+541)** | **541 (+541)** | 1 (+1) | 2 (+2) |

540 requests are exactly the 30% of the load that places new orders. Without
`CONTROL_ORDERS_ENABLED`, all of them failed: with the answer 503, as expected, except 19
in the 20 crash runs that got no answer because of the crash itself.

## Why the moment matters for `replicas`

The moment is counted within a one-second beat that starts when the hit pod became ready.

**Gentle removal:**

| Moment (ms) | Users affected for (s): 1 | 2 | Ready again after (s): 1 | 2 |
| --- | --- | --- | --- | --- |
| 0 | 0.95 | 1.00 | 1.18 | 1.18 |
| 100 | nobody | nobody | 1.08 | 1.06 |
| 200 | nobody | nobody | 0.96 | 0.97 |
| 300 | nobody | nobody | 0.90 | 0.87 |
| 400 | nobody | nobody | 0.77 | 0.76 |
| 500 | nobody | nobody | 0.68 | 0.67 |
| 600 | nobody | nobody | 0.57 | 0.58 |
| 700 | 4.30 | 4.30 | 5.48 | 5.48 |
| 800 | 4.20 | 4.20 | 5.38 | 5.38 |
| 900 | 1.00 | 1.00 | 1.25 | 1.29 |

- **100 to 600 ms: no outage.** The old pod still answers for about 1.1 seconds. The new
  pod is ready before that.
- **900 and 0 ms: about 1 second.** The new pod is ready slightly too late.
- **700 and 800 ms: about 4 seconds.** The new pod runs, but Kubernetes calls it ready
  only after more than 5 seconds. *Probable* cause: its first readiness check comes too
  early, and the next one follows 5 seconds later. This was not tested separately.

**Sudden crash:**

| Moment (ms) | Users affected for (s): 1 | 2 | Ready again after (s): 1 | 2 |
| --- | --- | --- | --- | --- |
| 0 | 2.05 | 1.00 | 2.23 | 1.20 |
| 100 | 1.95 | 1.95 | 2.09 | 2.09 |
| 200 | 1.85 | 1.85 | 1.98 | 1.99 |
| 300 | 1.75 | 1.70 | 1.86 | 1.87 |
| 400 | 1.65 | 1.65 | 1.77 | 1.81 |
| 500 | 1.55 | 1.55 | 1.66 | 1.67 |
| 600 | 1.45 | 1.45 | 1.58 | 1.57 |
| 700 | 1.35 | 1.35 | 1.48 | 1.47 |
| 800 | 1.25 | 1.25 | 1.39 | 1.39 |
| 900 | 1.15 | 1.15 | 1.30 | 1.27 |

A crash always causes an outage with 1 copy. It gets about 0.1 seconds shorter for every
0.1 seconds the crash comes later. So the app seems to come back on a one-second beat too.
At 0 ms the two batches differ (42 and 21 affected requests): that moment lies at the edge
of the beat, where a few milliseconds can decide about a whole second. Both are clearly
worse than normal.

**More rounds would probably not change UNPROVEN.** The 4 of 10 is not bad luck: the same
4 moments failed in both batches. The honest sentence is "it depends on the moment", and
the three verdicts have no word for that.

## Quality of the runs

| | Batch 1 | Batch 2 |
| --- | --- | --- |
| Name | `20261225T155003` | `20261225T181735` |
| Seed (decides the random order) | `e9b3b690` | `b1ad4a2b` |
| Runs planned and done | 80 | 80 |
| Valid | 80 | 80 |
| Invalid, failed or interrupted | 0 | 0 |
| Noisy, but valid and counted | 1 | 2 |
| Largest distance from the planned moment | 9 ms | 7 ms |
| Requests the load test could not send | 0 | 0 |
| Marker orders that survived | 80 | 80 |
| Runs with signs of data loss in the logs | 0 | 0 |
| Every run | [CSV](evidence/20261225T155003.csv) | [CSV](evidence/20261225T181735.csv) |

- **The noisy runs** had 1 or 2 seconds in which programs waited 100 ms or more for the
  disk. In batch 1 it was the normal copy (gentle, 700 ms). In batch 2 it was the orders
  control (crash, 300 ms) and `replicas` (gentle, 500 ms). The other batch had no noise in
  these runs and gave the same answer.
- **Same test:** rules version 1 and the same checksum of code, rules, chart, load and
  images in both batches:
  `e5957ac9208df6ba185aef8f54b5bdb1781a7c6bf905fa941ae30162652887aa`.
- **Recount:** a separate script counted all 160 raw logs again. Every number matched the
  CSV files and the database.
- **Not counted:** a practice batch of 16 runs and an interruption test were done before
  batch 1, to test the tool. They are kept in the database under names that start with
  `practice-`. Neither the code nor the rules changed after them.

## What this does not show

- **"NO EFFECT FOUND" is not "not needed".** It means: not seen in these tests. A problem
  that appears in 1 of 4 failures is still missed by ten rounds about 6% of the time.
- **Both batches used the same 10 moments.** Batch 2 shows that the results repeat. It
  does not show what happens between those moments.
- **Only two failures** were tested: the loss of one app pod, gently or by a crash. Not
  tested: a slow database, a full node, a new version being rolled out.
- **Light load on one laptop.** 20 requests per second. Under heavy load, 3 copies could
  matter for other reasons.
- **"1 copy" is what the test compares.** It shows that 1 is too few, not that 3 is right.
  Two copies were not tested.
- **The other 6 settings have no verdict yet.** Only `replicas` and the controls were
  judged.
- **Do not compare these counts with Phases 1 and 2.** The load test changed: it now also
  uses the pages and the order form.

## The decisions in simple words

- **Why controls?** They test the tester, like weighing a known 1 kg before trusting a
  scale.
- **Why the rules first?** Whoever sees the results first can choose a limit that proves
  anything.
- **Why at least 10 more?** Normal copies also lose a few requests in a crash, here 0 to 7.
  The limit must be above that. The unused control differed by at most 5.
- **Why 9 of 10 and not 10?** One round may go wrong by chance. More than one means the
  effect is not reliable.
- **Why is "no effect" stricter, with 0 of 10?** Removing a needed setting by mistake is
  worse than keeping a useless one.
- **Why two batches?** If the same test gives another answer the next time, it was not an
  answer.
- **Why ten moments?** One moment only would have called gentle removal harmless, or
  always harmful, depending on the moment chosen.
- **Why is one failure type enough for NEEDED?** A seat belt is needed even if it does
  nothing on most trips.
