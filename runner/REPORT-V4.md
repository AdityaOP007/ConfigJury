# Rules version 4: five new tests

[Version 4](VERDICT-RULES-V4.md) was written **after** seeing the results of version 3, because version 3 lost clear answers to one unsteady
round. So it was frozen first (commit `20fc5bb`), and then tried only on new runs: five tests of a sudden crash in the sample shop, on 28 and
29 December 2026. The list and its order were fixed before the first run. No rule was changed and no test was done again for a better answer.

| # | Test | Expected | Verdict | Extra affected requests | Worse rounds | Bad rounds | Repeated rounds |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | control: unused setting | NO EFFECT FOUND | **UNPROVEN** | -6 to 4 | 0 of 10 | 0 | **4** |
| 2 | control: orders enabled | NEEDED | **NEEDED** | 534 to 540 | 10 of 10 | 0 | 1 |
| 3 | control: unused setting, new seed | NO EFFECT FOUND | **UNPROVEN** | -53 to 8 | 0 of 10 | 2 | **6** |
| 4 | control: orders enabled, new seed | NEEDED | **UNPROVEN** | 482 to 544 | 10 of 10 | 3 | **5** |
| 5 | `replicas` | not known | **UNPROVEN** | 23 to 56 | 10 of 10 | 0 | **5** |

"Affected" means failed or slower than 500 ms. "Extra" compares with the higher of the two normal copies. A **bad round** is one in which
the two normal copies, which are identical, differ by 10 or more. A round is **repeated** if the laptop's disk or CPU was busy in it.
More than 3 repeated rounds always mean UNPROVEN.

## What this says

**No wrong verdict, but only one answer in five tests.** Version 4 was made to get more answers, and here it did not. In all four UNPROVEN
tests the reason is the same: too many rounds had to be repeated, 21 of 50 in total.

- **The unused control never got its expected NO EFFECT FOUND**, in two tests. So version 4 has no proof on real runs that it can
  recognise a line without effect.
- **`replicas` stays UNPROVEN.** Without the line, all 10 rounds were clearly worse, and the normal copies differed by at most 5. That looks
  clear, but the limit on repeated rounds was written down before the test, and it was passed. So this is no verdict.
- **Tests 3 and 4 would be UNPROVEN anyway**, because they have 2 and 3 bad rounds, and at most one is allowed.

## Afterwards: `DB_POOL_SIZE` in a database stall

This test was not one of the five. It was planned as the next one before their results were complete, and was run once, on 29 December 2026, by the
same frozen rules.

| Test | Verdict | Extra affected requests | Worse rounds | Bad rounds | Repeated rounds | Limit |
| --- | --- | --- | --- | --- | --- | --- |
| `DB_POOL_SIZE`, database stall | **NO EFFECT FOUND** | -11 to 1 | 0 of 10 | 0 | 1 | 40 |

The two normal copies differed by at most 15. In all 33 runs the app used up all its connections, so the line was really put to use. The answer is
the expected one, because the line repeats the app's own default of 10. It is the same as in [Phase 5B](REPORT-5B.md), by version 3.
But this is not a control, and the failure and the limit are different from those of the five tests. So it does not replace the missing proof
from the unused control. All 33 runs are valid, the markers survived in all of them, and the separate recount matched. Only 1 run was noisy.

## Why so many repeats

A round has three runs of 90 seconds, and one second of a busy disk (100 ms or more of waiting) or a busy CPU (over 80%) in any of them is
enough. That is strict: in the five crash tests, 56 of the 213 valid runs were marked. Waiting for a quiet disk before each round did not help. The disk was
always quiet within 15 seconds, and became busy later, during the runs.

What kept the laptop busy is not known. It is a normal computer in use, and other clusters and containers run on it.
A computer that does nothing else would probably give more answers. We have not tried that.

The [simulation](simulations/rules-v4.ts) gave version 4 more answers than version 3. But in it, at most about 13% of the runs are noisy.
Here it was 26%, so its numbers on how often there is an answer do not hold for this laptop.

## Can the numbers of the five tests be trusted?

- **Runs:** 213 valid runs count or are kept as replaced originals. Two more were invalid, because the crash came 267 ms and 80 ms away from its
  planned moment. They were done again once, as the rules say.
- **Interruptions:** test 3 was interrupted twice and test 4 once, by closing the program that ran them or by shutting the laptop down. The three
  runs that were cut off are kept as "failed", and were done again. Test 3 has a pause of more than three hours between its runs, test 4 one of ten hours.
- **Recount:** separate code counted all 213 raw logs again. Every number matched the CSV files.
- **Same code from start to end:** all runs have the same image and the same checksum over the runner, the settings, the shop and the projects.
- **Markers:** the saved order survived in all 213 runs.

## Every round

In brackets: for the second normal copy, the difference from the first one. For the copy without the line, the difference from the higher of the two.
Bold: at or above the limit. \*: the run was noisy.

### Test 1. Control: unused setting

Batch `hand-sample-shop-20261228T122119`, limit 10.

| Round | Moment (ms) | Normal | Second normal | Line removed |
| --- | --- | --- | --- | --- |
| 1, first try, not used | 50 | 11 \* | 7 (-4) | 6 (-5) |
| 1, repeat | 50 | 6 | 5 (-1) | 8 (+2) |
| 2, first try, not used | 150 | 10 | 8 (-2) | 7 (-3) \* |
| 2, repeat | 150 | 5 | 7 (+2) | 4 (-3) |
| 3 | 250 | 5 | 5 (+0) | 2 (-3) |
| 4 | 350 | 6 | 7 (+1) | 5 (-2) |
| 5, first try, not used | 450 | 6 \* | 3 (-3) | 5 (-1) \* |
| 5, repeat | 450 | 4 \* | 10 (+6) \* | 4 (-6) |
| 6 | 550 | 4 | 2 (-2) | 2 (-2) |
| 7 | 650 | 4 | 4 (+0) | 8 (+4) |
| 8 | 750 | 1 | 3 (+2) | 3 (+0) |
| 9, first try, not used | 850 | 1 | 2 (+1) | 8 (+6) \* |
| 9, repeat | 850 | 2 | 4 (+2) \* | 2 (-2) |
| 10 | 950 | 1 | 2 (+1) | 0 (-2) |

### Test 2. Control: orders enabled

Batch `hand-sample-shop-20261228T134457`, limit 10.

| Round | Moment (ms) | Normal | Second normal | Line removed |
| --- | --- | --- | --- | --- |
| 1 | 50 | 4 | 7 (+3) | **546 (+539)** |
| 2 | 150 | 6 | 3 (-3) | **546 (+540)** |
| 3 | 250 | 3 | 9 (+6) | **543 (+534)** |
| 4 | 350 | 7 | 5 (-2) | **545 (+538)** |
| 5 | 450 | 1 | 5 (+4) | **542 (+537)** |
| 6 | 550 | 2 | 2 (+0) | **542 (+540)** |
| 7 | 650 | 4 | 3 (-1) | **541 (+537)** |
| 8 | 750 | 1 | 0 (-1) | **541 (+540)** |
| 9, first try, not used | 850 | 2 | 2 (+0) | **540 (+538)** \* |
| 9, repeat | 850 | 3 | 1 (-2) | **543 (+540)** |
| 10 | 950 | 1 | 0 (-1) | **540 (+539)** |

### Test 3. Control: unused setting, new seed

Batch `hand-sample-shop-20261228T144744`, limit 10.

| Round | Moment (ms) | Normal | Second normal | Line removed |
| --- | --- | --- | --- | --- |
| 1 | 50 | 8 | 6 (-2) | 9 (+1) |
| 2, first try, not used | 150 | 7 | 6 (-1) \* | 6 (-1) \* |
| 2, repeat | 150 | 7 \* | 4 (-3) | 4 (-3) |
| 3, first try, not used | 250 | 12 \* | 6 (-6) | 8 (-4) |
| 3, repeat | 250 | 12 \* | 7 (-5) | 2 (-10) \* |
| 4, first try, not used | 350 | 5 | 3 (-2) \* | 4 (-1) |
| 4, repeat | 350 | 2 | 4 (+2) | 4 (+0) |
| 5 | 450 | 2 | 3 (+1) | 5 (+2) |
| 6 | 550 | 1 | 4 (+3) | 2 (-2) |
| 7, first try, not used | 650 | 10 \* | 5 (-5) | 5 (-5) \* |
| 7, repeat | 650 | 2 \* | **57 (+55)** \* | 4 (-53) \* |
| 8, first try, not used | 750 | 0 | 6 (+6) \* | 6 (+0) \* |
| 8, repeat | 750 | 2 | 3 (+1) \* | 11 (+8) \* |
| 9 | 850 | 3 | 2 (-1) | 2 (-1) |
| 10, first try, not used | 950 | 1 \* | 1 (+0) | 0 (-1) |
| 10, repeat | 950 | 11 | **0 (-11)** | 0 (-11) |

### Test 4. Control: orders enabled, new seed

Batch `hand-sample-shop-20261228T194110`, limit 10.

| Round | Moment (ms) | Normal | Second normal | Line removed |
| --- | --- | --- | --- | --- |
| 1 | 50 | 8 | 3 (-5) | **541 (+533)** |
| 2, first try, not used | 150 | 118 \* | **5 (-113)** | **543 (+425)** \* |
| 2, repeat | 150 | 6 | 4 (-2) \* | **545 (+539)** |
| 3, first try, not used | 250 | 3 \* | 10 (+7) \* | **547 (+537)** |
| 3, repeat | 250 | 6 | **58 (+52)** \* | **540 (+482)** \* |
| 4, first try, not used | 350 | 7 | 4 (-3) \* | **544 (+537)** \* |
| 4, repeat | 350 | 5 | **17 (+12)** \* | **542 (+525)** \* |
| 5 | 450 | 4 | 4 (+0) | **542 (+538)** |
| 6, first try, not used | 550 | 3 \* | 2 (-1) \* | **542 (+539)** |
| 6, repeat | 550 | 20 \* | **4 (-16)** \* | **541 (+521)** |
| 7 | 650 | 3 | 3 (+0) | **547 (+544)** |
| 8, first try, not used | 750 | 2 | 3 (+1) \* | **542 (+539)** |
| 8, repeat | 750 | 11 \* | 2 (-9) | **542 (+531)** \* |
| 9 | 850 | 2 | 1 (-1) | **542 (+540)** |
| 10 | 950 | 1 | 8 (+7) | **540 (+532)** |

### Test 5. `replicas`

Batch `hand-sample-shop-20261229T071054`, limit 10.

| Round | Moment (ms) | Normal | Second normal | Line removed |
| --- | --- | --- | --- | --- |
| 1 | 50 | 7 | 7 (+0) | **41 (+34)** |
| 2 | 150 | 8 | 3 (-5) | **39 (+31)** |
| 3 | 250 | 6 | 4 (-2) | **37 (+31)** |
| 4, first try, not used | 350 | 2 \* | 10 (+8) \* | **35 (+25)** |
| 4, repeat | 350 | 4 | 4 (+0) | **60 (+56)** \* |
| 5, first try, not used | 450 | 7 \* | 4 (-3) | **43 (+36)** \* |
| 5, repeat | 450 | 9 \* | 4 (-5) | **55 (+46)** \* |
| 6 | 550 | 4 | 4 (+0) | **31 (+27)** |
| 7, first try, not used | 650 | 2 | 2 (+0) | **78 (+76)** \* |
| 7, repeat | 650 | 2 | 4 (+2) | **30 (+26)** \* |
| 8, first try, not used | 750 | 4 \* | 6 (+2) \* | **27 (+21)** |
| 8, repeat | 750 | 3 | 1 (-2) | **27 (+24)** |
| 9 | 850 | 2 | 1 (-1) | **25 (+23)** |
| 10, first try, not used | 950 | 0 | **15 (+15)** \* | 23 (+8) |
| 10, repeat | 950 | 0 | 1 (+1) | **24 (+23)** |

### Afterwards: `DB_POOL_SIZE`, database stall

Batch `hand-sample-shop-20261229T085144`, limit 40.

| Round | Moment (ms) | Normal | Second normal | Line removed |
| --- | --- | --- | --- | --- |
| 1 | 0 | 261 | 257 (-4) | 257 (-4) |
| 2, first try, not used | 100 | 251 | 257 (+6) | 263 (+6) \* |
| 2, repeat | 100 | 255 | 257 (+2) | 255 (-2) |
| 3 | 200 | 253 | 258 (+5) | 250 (-8) |
| 4 | 300 | 257 | 251 (-6) | 254 (-3) |
| 5 | 400 | 258 | 260 (+2) | 255 (-5) |
| 6 | 500 | 260 | 261 (+1) | 257 (-4) |
| 7 | 600 | 261 | 246 (-15) | 250 (-11) |
| 8 | 700 | 259 | 255 (-4) | 257 (-2) |
| 9 | 800 | 263 | 265 (+2) | 266 (+1) |
| 10 | 900 | 255 | 259 (+4) | 252 (-7) |
