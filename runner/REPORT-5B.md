# Phase 5B: the sample shop, tested again

The shop's older verdicts were out of date: its image, the file with the tested settings and the rules had changed.
So six lines were tested again on 27 December 2026, by [rules version 3](VERDICT-RULES-V3.md). The rules, the limits and the
code of the runner were fixed before the first run. `replicas` was not tested again: its UNPROVEN
from [Phase 5A](REPORT-5A.md#the-sample-shop-is-unproven-and-stays-so) is up to date and stays.

| Test | Verdict | Clearly worse rounds | Rounds without recovery | Extra affected requests | Biggest gap between the normal copies | Limit |
| --- | --- | --- | --- | --- | --- | --- |
| `DB_POOL_SIZE`, database stall | **NO EFFECT FOUND** | 0 of 10 | 0 of 10 | -32 to 19 | 36 | 40 |
| `REQUEST_TIMEOUT_MS`, database stall | **NO EFFECT FOUND** | 0 of 10 | 0 of 10 | -11 to 15 | 9 | 40 |
| liveness probe, freeze | **NEEDED** | 0 of 10 | 10 of 10 | -10 to 8 | 13 | 40 |
| readiness probe, freeze | **NEEDED** | 10 of 10 | 0 of 10 | 274 to 347 | 32 | 40 |
| control: unused setting, sudden crash | **UNPROVEN** | 1 of 10 | 0 of 10 | -2 to 72 | 3 | 10 |
| control: orders enabled, sudden crash | **UNPROVEN** | 10 of 10 | 0 of 10 | 522 to 541 | 15 | 10 |

"Affected" means failed or slower than 500 ms.

## Both controls are UNPROVEN

The controls are two lines with a known answer. They test ConfigJury itself. In Phase 3A both got the right verdict, twice.
This time neither got a wrong one, but neither got the expected one:

| Control | Expected | Result | What decided it |
| --- | --- | --- | --- |
| unused setting | NO EFFECT FOUND | **UNPROVEN** | Round 2: the copy without the line had 79 affected requests, the normal copy 7. The other 9 rounds differed by at most 2. |
| orders enabled | NEEDED | **UNPROVEN** | Round 5: the two normal copies had 19 and 4 affected requests. Without the line, every round had 522 to 541 more. |

**Probable reason:** the laptop's disk. In both deciding runs, programs waited for the disk: in 19 of the seconds in the first run,
and in 3 in the second. Some requests were already slow or failed about 9 seconds *before* the crash, in the same seconds in which the disk was busy.
So the crash and the removed line cannot explain those. What kept the disk busy is not known.

The rules say that such a run is marked as noisy, and still counts. So both verdicts stay UNPROVEN. No limit was changed and no
test was repeated. This shows a weakness of version 3: with a limit of 10, one busy moment of the disk in 30 runs can take away the verdict.
A better rule would need a version 4, written before new runs.

**Does this make the other four verdicts wrong?** The rules do not link them. Each test has its own second normal copy, which stayed
below the limit in all four. But the controls are our check of the tool itself, and this time they
gave no fresh proof. The last one is from Phase 3A, by rules version 1. What supports the other four is that they are what the code and
the logs predict: two lines repeat a default, and the logs show both probes at work.

## `DB_POOL_SIZE` and `REQUEST_TIMEOUT_MS` have no effect

Both lines repeat the app's own default (10 connections and 5000 ms), so removing them changes nothing in the running app.
Both were really put to use: one copy used all 10 connections, and requests reached the time limit.
This does not say that the values 10 and 5000 are good, or that the lines are useless as documentation. If the default in the
app's code changes one day, the app without the line follows it.

In round 5 of `DB_POOL_SIZE`, the normal copy had 292 affected requests, the second normal copy 256 and the copy without the
line 260. The gap of 36 is close to the limit of 40. At 40 the verdict would have been UNPROVEN.

## The probes are NEEDED

- **Liveness probe:** without it, the frozen copy never came back, in 10 of 10 rounds. Users hardly noticed (-10 to +8 requests),
  because the readiness probe sent them to the other two copies.
- **Readiness probe:** without it, users were sent to the frozen copy until it was restarted: 274 to 347 more affected requests in every round.

## Can the numbers be trusted?

- **Runs:** 180 of 180 planned runs are valid. 11 were noisy (slow disk), and are counted and marked \*.
- **Recount:** separate code counted all 180 raw logs again. Every number matched the CSV files.
- **Same code from start to end:** a checksum over the runner, the settings, the shop and the projects was the same before and after.
- **Markers:** the saved order survived in all 180 runs.

## Every round

In brackets: the difference from the normal copy. Bold: at or above the limit.

### `DB_POOL_SIZE`, database stall

Batch `hand-sample-shop-20261227T095513`, limit 40, noisy runs: 2.

| Round | Moment (ms) | Normal | Second normal | Line removed |
| --- | --- | --- | --- | --- |
| 1 | 0 | 251 | 264 (+13) | 256 (+5) |
| 2 | 100 | 261 | 255 (-6) | 251 (-10) \* |
| 3 | 200 | 256 | 261 (+5) | 260 (+4) |
| 4 | 300 | 251 | 256 (+5) | 258 (+7) |
| 5 | 400 | 292 \* | 256 (-36) | 260 (-32) |
| 6 | 500 | 262 | 260 (-2) | 260 (-2) |
| 7 | 600 | 261 | 259 (-2) | 263 (+2) |
| 8 | 700 | 241 | 255 (+14) | 260 (+19) |
| 9 | 800 | 254 | 257 (+3) | 258 (+4) |
| 10 | 900 | 260 | 260 (+0) | 262 (+2) |

### `REQUEST_TIMEOUT_MS`, database stall

Batch `hand-sample-shop-20261227T103554`, limit 40, noisy runs: 0.

| Round | Moment (ms) | Normal | Second normal | Line removed |
| --- | --- | --- | --- | --- |
| 1 | 0 | 255 | 258 (+3) | 252 (-3) |
| 2 | 100 | 254 | 257 (+3) | 259 (+5) |
| 3 | 200 | 255 | 253 (-2) | 252 (-3) |
| 4 | 300 | 259 | 262 (+3) | 263 (+4) |
| 5 | 400 | 250 | 258 (+8) | 258 (+8) |
| 6 | 500 | 259 | 262 (+3) | 253 (-6) |
| 7 | 600 | 259 | 262 (+3) | 263 (+4) |
| 8 | 700 | 262 | 261 (-1) | 252 (-10) |
| 9 | 800 | 258 | 262 (+4) | 247 (-11) |
| 10 | 900 | 248 | 257 (+9) | 263 (+15) |

### Liveness probe, freeze

Batch `hand-sample-shop-20261227T111615`, limit 40, noisy runs: 2. NR: not all copies were ready at the end.

| Round | Moment (ms) | Normal | Second normal | Line removed |
| --- | --- | --- | --- | --- |
| 1 | 250 | 88 \* | 86 (-2) | 81 (-7) NR |
| 2 | 1750 | 73 | 70 (-3) | 81 (+8) NR \* |
| 3 | 3250 | 64 | 63 (-1) | 54 (-10) NR |
| 4 | 4750 | 54 | 52 (-2) | 56 (+2) NR |
| 5 | 6250 | 82 | 83 (+1) | 82 (+0) NR |
| 6 | 7750 | 68 | 74 (+6) | 61 (-7) NR |
| 7 | 9250 | 54 | 65 (+11) | 53 (-1) NR |
| 8 | 10750 | 79 | 76 (-3) | 82 (+3) NR |
| 9 | 12250 | 73 | 60 (-13) | 71 (-2) NR |
| 10 | 13750 | 66 | 57 (-9) | 66 (+0) NR |

### Readiness probe, freeze

Batch `hand-sample-shop-20261227T123213`, limit 40, noisy runs: 3.

| Round | Moment (ms) | Normal | Second normal | Line removed |
| --- | --- | --- | --- | --- |
| 1 | 250 | 101 | 69 (-32) | **379 (+278)** \* |
| 2 | 1750 | 69 | 69 (+0) | **396 (+327)** \* |
| 3 | 3250 | 74 | 72 (-2) | **393 (+319)** |
| 4 | 4750 | 63 | 49 (-14) | **410 (+347)** |
| 5 | 6250 | 73 | 74 (+1) | **417 (+344)** |
| 6 | 7750 | 70 | 73 (+3) | **395 (+325)** \* |
| 7 | 9250 | 58 | 66 (+8) | **400 (+342)** |
| 8 | 10750 | 78 | 80 (+2) | **367 (+289)** |
| 9 | 12250 | 70 | 82 (+12) | **344 (+274)** |
| 10 | 13750 | 58 | 71 (+13) | **368 (+310)** |

### Control: unused setting, sudden crash

Batch `hand-sample-shop-20261227T134226`, limit 10, noisy runs: 3.

| Round | Moment (ms) | Normal | Second normal | Line removed |
| --- | --- | --- | --- | --- |
| 1 | 0 | 1 | 0 (-1) | 0 (-1) |
| 2 | 100 | 7 | 5 (-2) | **79 (+72)** \* |
| 3 | 200 | 6 | 6 (+0) | 7 (+1) |
| 4 | 300 | 4 | 7 (+3) | 5 (+1) |
| 5 | 400 | 7 | 6 (-1) | 5 (-2) |
| 6 | 500 | 5 | 2 (-3) | 4 (-1) |
| 7 | 600 | 3 | 4 (+1) | 2 (-1) |
| 8 | 700 | 2 | 1 (-1) | 0 (-2) |
| 9 | 800 | 2 | 0 (-2) | 2 (+0) \* |
| 10 | 900 | 1 | 4 (+3) \* | 1 (+0) |

### Control: orders enabled, sudden crash

Batch `hand-sample-shop-20261227T143750`, limit 10, noisy runs: 1.

| Round | Moment (ms) | Normal | Second normal | Line removed |
| --- | --- | --- | --- | --- |
| 1 | 0 | 0 | 2 (+2) | **540 (+540)** |
| 2 | 100 | 7 | 5 (-2) | **544 (+537)** |
| 3 | 200 | 10 | 8 (-2) | **544 (+534)** |
| 4 | 300 | 5 | 5 (+0) | **544 (+539)** |
| 5 | 400 | 19 \* | **4 (-15)** | **541 (+522)** |
| 6 | 500 | 5 | 6 (+1) | **543 (+538)** |
| 7 | 600 | 3 | 4 (+1) | **542 (+539)** |
| 8 | 700 | 2 | 4 (+2) | **543 (+541)** |
| 9 | 800 | 2 | 1 (-1) | **541 (+539)** |
| 10 | 900 | 1 | 1 (+0) | **540 (+539)** |
