# Verdict rules, version 3

Rules version: 3

Written on 2026-12-26, before any real run they judge. They must not change after results are
seen. Every batch stores the checksum of this file, and its limits. [Version 1](VERDICT-RULES.md)
and [version 2](VERDICT-RULES-V2.md) stay as they are, and so does every verdict they gave.
Anything not mentioned here is the same as in version 2.

## Why a new version

Versions 1 and 2 were made for the sample shop: their limits were chosen for it, and its unused
line `CONTROL_UNUSED` showed how much two equal copies differ. Other apps have neither.

## 1. The limit is calculated

"Clearly worse" still means: at least this many more affected requests than the normal copy of
the same round. The limit is now calculated from the app's own chart, before the first run:

1. **Bad seconds:** how long a broken copy usually still gets visitors.
   - Freeze, with a readiness probe: half a period + period x (allowed failures - 1) + timeout.
     Without one, the same with the liveness probe, plus the grace period.
   - Gentle removal and sudden crash: 0.5 seconds. That is how fast Kubernetes noticed a dead
     copy in the old crash rounds. It does not depend on the app.
2. **Requests in that time:** 20 per second x bad seconds.
3. **Usual lucky difference:** Kubernetes picks a copy at random for every request, so two equal
   copies differ by chance, usually by about sqrt(2 x requests x 1/copies x (1 - 1/copies)).
4. **Limit:** 4 x that, rounded up to the next 10, and at least 10.

Four times the usual difference is almost never reached by luck. In 45,000 simulated rounds, two
equal copies reached it twice.

For the sample shop this gives 10 and 40, the limits of version 2. Its database stall keeps the
limit of 40. No other app has a stall.

## 2. Every full test has a second normal copy

Each round has three copies in random order: the normal copy, a second normal copy, and the copy
without the line. The second one is installed in exactly the same way as the first.

- If the two normal copies differ by the limit or more **in any round, in either direction**, the
  verdict is **UNPROVEN**: the test was too noisy. The same if only one of the two recovered.
  "Better" counts too, because a bad first copy could hide a real effect.
- A round without a valid second normal copy counts as a missing round.
- The changed copy is compared with the first normal copy only, as before.

## 3. The three verdicts

First the check above. Then the same as in version 2: NEEDED needs 9 of 10 rounds, NO EFFECT
FOUND needs 10 of 10, and everything else is UNPROVEN.

## 4. Moments and length follow the app's own probes

- **Freeze:** the moment is counted from when the hit copy became ready: a whole number of its
  slowest probe's periods, plus 250 ms and steps of 15% of that period. This spreads over the time
  between two checks. A moment closer than 250 ms to a readiness check is moved by 250 ms.
  A copy without a readiness probe is counted from its container's start plus the app's usual time
  to become ready, which `app check` measures.
- **Load in a freeze:** 30 seconds + one period of the slowest probe + the time until the liveness
  probe gives up + the grace period + the time to start again + 10 spare. The same for all copies.
- **Load in a gentle removal or crash:** 90 seconds, as before.
- The freeze stops every process in the app's container, not only the first one.

## 5. No internet

Test copies cannot reach the internet. A run in which they could is invalid.
