# Verdict rules, version 4

Rules version: 4

Written on 2026-12-28, **after seeing the results of version 3**, and before any run it judges.
Version 3 gave "too noisy" to tests whose answer looked clear, and that is why this version exists.
So it may only judge batches that were started with it. The program refuses to judge an older batch
by it. Versions [1](VERDICT-RULES.md), [2](VERDICT-RULES-V2.md) and [3](VERDICT-RULES-V3.md) stay as
they are, and so does every verdict they gave. This file must not change after the first run.
Anything not mentioned here is the same as in version 3, also how the limit is calculated.

## Two words that are easy to confuse

- **Noisy** is about the laptop. A run is noisy if, in any one second of its load, programs waited
  100 ms or more for the disk, or the CPU was over 80% busy. This is measured from Linux's own
  counters. Response times and failed requests are never used for it.
- A **bad round** is about the app. The two normal copies, which are identical, differ by the limit
  or more, in either direction.

## 1. Worse than both normal copies

The **effect** of a round is the number of affected requests of the changed copy, minus the higher
number of the two normal copies. A round is **worse** if its effect is at least the limit.

## 2. NEEDED

- **No bad round:** as in version 3. At least 9 of 10 rounds are worse, or in at least 9 of 10 rounds
  only the copy without the line did not recover.
- **Exactly one bad round:** only if the other 9 rounds are all there, all tested and all worse, and
  their smallest effect is at least **3 times** the biggest gap between the two normal copies in any
  round, including the bad one. A lost recovery cannot replace this.
- **Two or more bad rounds:** never. The verdict is UNPROVEN.

If only one of the two normal copies recovered, in any round, the verdict is UNPROVEN, as in version 3.

## 3. NO EFFECT FOUND

Exactly as strict as in version 3: all 10 rounds are there and tested, no bad round, no lost
recovery, and in no round was the changed copy the limit or more above the **first** normal copy.
Comparing with the higher normal copy (section 1) must not make this easier.

Everything else is UNPROVEN.

## 4. Crash moments

The moments of a sudden crash are 50, 150, 250 ... 950 ms, instead of 0, 100, 200 ... 900 ms.
At exactly 0 ms, a few milliseconds decide between an outage of a whole second and none.
The other failures keep their moments.

## 5. Noisy rounds are repeated once

- After the three runs of a round, look at the runs that count. If any of them is noisy, the whole
  round is done once more: all three copies, in the same order, with the failure at the same moment.
- Only the noisy mark decides this. The results of the round are not looked at.
- The repeat is used, **whatever it shows**: also if it is noisy again, and also if it is a bad round.
  If a run of the repeat is missing, the round is missing. The original is never used again.
- The original stays in the raw files, the CSV file, the report and on the website.
- If **more than 3** rounds had to be repeated, the verdict is UNPROVEN, whatever the rounds show.
- Gaps between normal copies are taken from the rounds that are used, not from replaced ones.
- A run that is invalid or failed is still repeated once by itself, as before.

## 6. Waiting for a quiet disk

Before each round, also before a repeated one, the runner waits until programs waited less than
100 ms per second for the disk, for 10 seconds in a row. It waits at most 2 minutes and then goes on.
The time it waited, and whether the disk became quiet, is saved with the first run of the round.

Sections 5 and 6 are for full tests. A quick look of one round never gives a verdict.
