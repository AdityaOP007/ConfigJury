# Verdict rules, version 2

Rules version: 2

Written on 2026-12-26, before any real run they judge. After the first practice, and still
before any real run, the moments of the freeze were corrected. The limits were not. They must not change after results
are seen. Every batch stores the checksum of this file. [Version 1](VERDICT-RULES.md)
stays as it is. Anything not mentioned here is the same as in version 1.

## What is new

1. Two new failures: **freeze** and **stall**.
2. A second measure: **recovery**.
3. A higher limit for the two new failures.
4. A setting that was not really tested can never be NEEDED.

## What is measured

- **Affected requests:** as in version 1. Failed requests + correct answers slower than
  500 ms, compared with the normal copy from the same round.
- **Clearly worse** = at least this many more affected requests than that normal copy:

| Failure | Limit |
| --- | --- |
| Gentle removal, sudden crash | 10, as in version 1 |
| Freeze, stall | 40 |

- **Why 40?** Kubernetes picks a copy at random for every request. In a freeze or a stall
  this decides who is affected, so two identical copies differ by chance. In a simulation
  made before any run, a difference of 10 or more came up in 10 to 20% of the rounds, and
  one of 40 or more in fewer than 1 of 1000.
- **Recovered** = at the end of the load, all expected copies are ready. A copy that was
  crashed or frozen counts only after its restart, because without a readiness probe
  Kubernetes keeps calling a frozen copy ready.
- **Lost recovery** = the normal copy recovered and the changed copy of that round did
  not. If the normal copy did not recover either, the round says nothing about recovery.

## The three verdicts

For one failure type, over 10 rounds. Only rounds in which the setting was really tested
count for NEEDED.

- **NEEDED:** clearly worse in at least 9 of 10 rounds, **or** lost recovery in at least 9
  of 10 rounds. The two are not added together.
- **NO EFFECT FOUND:** all 10 rounds are there, the setting was really tested in every one,
  it was not clearly worse in any, the normal copy recovered in all, and recovery was not
  lost in any.
- **UNPROVEN:** everything else.

Overall, over all failure types the setting was tested with: as in version 1. A setting
that was not tested with any failure is UNPROVEN.

"NO EFFECT FOUND" for a line that repeats the app's own default means that the **line**
changes nothing. It does not mean that the feature is useless.

## The failures

- **Freeze:** one app process is paused with SIGSTOP from the node. It is alive but does
  not answer. The test never unpauses it.
  - The moment is counted from when the hit pod became ready, because its readiness checks
    repeat every 5 seconds from then on: a whole number of 10 seconds, plus 250, 1750, 3250
    ... 13750 ms. This spreads over the 5 seconds between two readiness checks and the 10
    seconds between two liveness checks, and is never closer than 250 ms to a readiness
    check. The freeze comes 30 to 40 seconds after the start of the load.
  - Without a readiness probe, "ready" only means "started". That copy is therefore counted
    from its pod's start plus 5.46 seconds, the usual time the other copies need to become
    ready. So all copies freeze at about the same point of the liveness checks, which repeat
    every 10 seconds from the pod's start.
  - If a round still slips by one check, it is kept, counted and reported.
  - Load: 120 seconds. Freeze by 40 + at most 32 until liveness gives up (3 x 10 + 2) + 30
    of grace period + 8 to start = 110, plus 10 spare.
- **Stall:** the `orders` table is locked for 15 seconds (ACCESS EXCLUSIVE, as when a table
  is changed), so every request that needs it waits. The database itself ends the lock.
  - The moment is counted from the first request: 30 seconds plus 0, 100 ... 900 ms.
  - Load: 60 seconds. Stall by 31 + 15 of lock + 5 for the last waiting requests, plus 9
    spare.

A run is also **invalid** if the freeze is not proven (the process must be stopped, and do
nothing, every time it is looked at until it is killed), or if the lock did not last 15
seconds (at most 1 second more).

## Was the setting really tested?

| Setting | Proof | Looked for in |
| --- | --- | --- |
| liveness-probe | Kubernetes restarted the frozen copy after failed liveness checks | the normal copy |
| readiness-probe | the frozen copy, still running, was taken out of the Service | the normal copy |
| db-pool-size | a copy used all its connections, and pages that never use the locked table waited over 500 ms | both copies |
| request-timeout | the app itself answered that a request took too long | both copies |
| the others | as in version 1 | both copies |

Without a probe, nothing can show that the probe would have acted. The changed copy is
known to have had the same failure, because an unproven freeze makes a run invalid.
