# Phase 3B: what practice showed

Written on 2026-12-26, before the first real run. Practice never gives a verdict. All runs
are kept in `runner/results/` under names that start with `practice-`.

**Rules version 2 frozen before batch 1.** SHA-256 of `VERDICT-RULES-V2.md`:
`385f969b8832b731eb45c3df62232d0583edeb50b492b0fdc7ea7f0f2f8f5953`

## Two mistakes in the test, found and fixed

1. **Wrong clock for the freeze.** Readiness checks repeat every 5 seconds from the moment a
   pod becomes ready. The first practice counted from the pod's start, which is 5.1 to 7.2
   seconds earlier, and different every time. In one round the frozen pod left the Service
   after 13.0 seconds in one copy and 8.3 in another. Now the freeze is counted from "ready",
   and its moments are at least 250 ms away from a readiness check.
2. **The copy without a readiness probe.** For it, "ready" only means "started", so it was
   frozen about 5.4 seconds away from the others in the 10-second beat of the liveness checks.
   Now it is counted from its pod's start plus 5.46 seconds, the median of 75 other pods.

The limits (10 and 40), the 9 of 10 rule and the recovery rule did not change.

## Predicted and measured, after the first fix

Seconds after the freeze. The last two rows are after the second fix.

| Copy | Moment (ms) | Since a liveness check | Left the Service: predicted / measured | Liveness gave up: predicted / measured | All ready again |
| --- | --- | --- | --- | --- | --- |
| normal | 7750 | 3.30 | 10.25 / 10.32 | 28.70 / 28.74 | 59.58 |
| no liveness | 7750 | - | 10.25 / 10.47 | never | never |
| no `CONTROL_UNUSED` | 7750 | 3.41 | 10.25 / 10.33 | 28.59 / 28.63 | 59.58 |
| normal | 250 | 5.82 | 12.75 / 12.82 | 26.18 / 26.23 | 57.08 |
| no liveness | 250 | - | 12.75 / 12.83 | never | never |
| no `CONTROL_UNUSED` | 250 | 5.90 | 12.75 / 12.83 | 26.10 / 26.14 | 57.09 |
| normal | 250 | 5.81 | 12.75 / 12.83 | 26.19 / 26.23 | 57.08 |
| no `CONTROL_UNUSED` | 250 | 6.39 | 12.75 / 12.83 | 25.61 / 25.65 | 61.10 |
| normal | 4750 | 0.63 | 8.25 / 8.35 | 31.38 / 31.41 | 62.63 |
| no `CONTROL_UNUSED` | 4750 | 1.90 | 8.25 / 8.30 | 30.10 / 30.14 | 65.58 |
| no readiness | 4750 | 0.21 | stays in it | 31.79 / 31.83 | 62.19 |
| no readiness | 250 | 5.71 | stays in it | 26.29 / 26.33 | 56.58 |

Every pod left at the predicted check. `CONTROL_UNUSED` differed from its normal copy by -11
to +10 affected requests, against a limit of 40.

**Known limit:** pods need slightly different times to become ready. At 4750 and 13750 ms this
can occasionally move the restart by one liveness check, 10 seconds. Such a round is kept,
counted and reported.
