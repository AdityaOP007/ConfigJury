# Verdict rules

Rules version: 1

Written on 2026-12-25, before any run they judge. They must not change after results
are seen. Every batch stores the checksum of this file. A change needs a new version
number and new runs.

## What is measured

- **Affected requests** = failed requests + correct answers slower than 500 ms.
- Each changed copy is compared with the **normal copy from the same round**.
- **Clearly worse** = at least **10 more** affected requests than that normal copy. The
  load is 20 requests per second, so this is about half a second of traffic.

## The three verdicts

For one failure type, over 10 rounds:

- **NEEDED:** clearly worse in at least **9 of 10** rounds.
- **NO EFFECT FOUND:** all 10 rounds are there, the setting was really tested in every
  one, and it was not clearly worse in any.
- **UNPROVEN:** everything else, such as mixed results, missing rounds or a setting
  that was not really tested.

Overall, over all failure types:

- **NEEDED:** NEEDED for at least one failure type.
- **NO EFFECT FOUND:** NO EFFECT FOUND for every failure type.
- **UNPROVEN:** everything else.

"NO EFFECT FOUND" is not "not needed". If a problem appears in 1 of 4 failures, ten
rounds can still miss it (the chance is about 6%).

## The experiment

- 10 rounds of gentle removal and 10 of sudden crash. In each round, every version runs
  once, in random order. The rounds are mixed in random order too. The seed is saved.
- **The same moment for all versions of a round.** A pod is reported ready on a
  one-second beat, so the moment is counted from there: a whole number of seconds after
  the hit pod itself became ready, plus the round's offset. The offsets are 0, 100, 200
  ... 900 ms. The failure comes 30 to 31 seconds after the start of the load.
- The planned and the actual moment are both saved.

## Valid, missing and noisy

These rules never look at the number of affected requests.

- A run is **invalid** if the test equipment had a problem. Examples: the failure was
  more than 50 ms away from its planned moment, the crash is not proven, or the laptop's
  clock jumped.
- An invalid or failed run is kept and repeated **once**, with the same moment. If that
  one is not valid either, the round is **missing**. A missing round never counts as
  clearly worse.
- A run that was **interrupted** (Ctrl+C, a killed runner) is kept and done again. It
  does not use up the one repeat.
- A valid run is **noisy** if, in any second of the load, programs waited 100 ms or more
  for the disk, or the CPU was more than 80% busy. Noisy runs count like all others.
  They are marked and their number is shown.

## Lost orders

A marker order is saved before the load and read back after it. A lost or changed marker
order is always reported by itself, whatever the verdict is.

## Was the setting really tested?

A setting can only show an effect if the situation happens in which it should matter.
It counts as tested in a round only if that situation was measured in **both** runs, the
normal and the changed one.

| Setting | It should matter when | Measured by |
| --- | --- | --- |
| memory-limit | a copy needs more memory than the limit | the kernel's memory counters |
| cpu-limit | a copy wants more CPU than the limit | the kernel's throttling counters |
| liveness-probe | the app hangs without ending | a restart after failed liveness checks |
| readiness-probe | a copy runs but cannot serve yet | a running copy held back from traffic |
| replicas | a copy is lost while users are active | a copy was removed or killed during the load |
| db-pool-size | a copy needs all its database connections | connections counted once a second |
| request-timeout | a request takes as long as the time limit | requests that reached the limit |
| control-orders-enabled | users place new orders | new orders sent during the load |
| control-unused | users use any part of the app | both pages, the order form and the whole API each gave a correct answer |

For the first four, the situation cannot be measured in a copy without the setting. So
with today's failure types they can be NEEDED or UNPROVEN, but never NO EFFECT FOUND.
Phase 3A judges only `replicas` and the two controls.
