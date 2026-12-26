# Phase 3B: verdicts for the probes, the pool size and the timeout

Two batches of 80 runs, on 26 December 2026. The [rules, version 2](VERDICT-RULES-V2.md)
were frozen before the first real run and did not change. Neither did the code.

## All 9 settings

| Setting | Verdict | Why |
| --- | --- | --- |
| Liveness probe | **NEEDED** | Without it, a frozen pod never recovered: 10 of 10 rounds, in both batches |
| Readiness probe | **NEEDED** | Without it, a frozen pod kept getting users: 265 to 384 more affected requests, in 10 of 10 rounds, in both batches |
| `replicas` | **NEEDED** | From [Phase 3A](REPORT-3A.md): worse in every crash. For a gentle removal it depends on the moment |
| `CONTROL_ORDERS_ENABLED` | **NEEDED** | From Phase 3A. Known to matter |
| `DB_POOL_SIZE` | **NO EFFECT FOUND** | The line repeats the app's own default, 10 |
| `REQUEST_TIMEOUT_MS` | **NO EFFECT FOUND** | The line repeats the app's own default, 5000 ms |
| `CONTROL_UNUSED` | **NO EFFECT FOUND** | Known to do nothing. The same in Phases 3A and 3B |
| Memory limit | **UNPROVEN** | Not tested: no verdict run removed it, and no test reached it. Most memory used here by one copy: 46 MB of 256 |
| CPU limit | **UNPROVEN** | Not tested: no verdict run removed it. It briefly slowed the app in 59 of the 80 freeze runs, so it does act, but nothing shows whether that matters |

- **Both batches gave the same verdicts**, for each failure and overall.
- **Phase 3A judged again with version 2:** no verdict changed, in either batch.

**Pool size and timeout: the line is redundant, the feature is not useless.** Both features
were used hard in every stall. Removing the line changed nothing because the app then uses
the same value. The line would matter if the app's default changed, or if another value
were wanted.

## Every round

Affected requests (failed, or slower than 500 ms), of about 2400 per freeze run and 1200
per stall run. "1" and "2" are the batches. In brackets: the difference from the normal copy
of the same round and batch. Bold: clearly worse, at least 40 more. NR: not all copies were
ready at the end. \*: this run or its normal copy was noisy.

### Freeze

| Moment (ms) | Normal: 1 | Normal: 2 | No liveness: 1 | No liveness: 2 | No readiness: 1 | No readiness: 2 | Unused control: 1 | Unused control: 2 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 250 | 92 | 93 | 93 (+1) NR | 81 (-12) NR | **358 (+266)** | **411 (+318)** | 82 (-10) | 80 (-13) |
| 1750 | 74 \* | 85 | 80 (+6) NR \* | 84 (-1) NR | **346 (+272)** \* | **368 (+283)** | 72 (-2) \* | 77 (-8) |
| 3250 | 54 | 67 | 60 (+6) NR | 73 (+6) NR | **374 (+320)** | **334 (+267)** | 57 (+3) | 58 (-9) |
| 4750 | 57 \* | 40 \* | 63 (+6) NR \* | 49 (+9) NR \* | **415 (+358)** \* | **424 (+384)** \* | 46 (-11) \* | 54 (+14) \* |
| 6250 | 76 \* | 81 | 86 (+10) NR \* | 79 (-2) NR | **417 (+341)** \* | **408 (+327)** | 79 (+3) \* | 78 (-3) |
| 7750 | 69 | 75 | 57 (-12) NR | 55 (-20) NR | **366 (+297)** | **392 (+317)** | 68 (-1) | 67 (-8) |
| 9250 | 66 | 68 | 64 (-2) NR | 59 (-9) NR | **371 (+305)** \* | **381 (+313)** | 51 (-15) \* | 58 (-10) |
| 10750 | 85 | 89 | 83 (-2) NR | 72 (-17) NR | **350 (+265)** | **381 (+292)** | 80 (-5) \* | 65 (-24) |
| 12250 | 79 | 63 | 77 (-2) NR | 75 (+12) NR | **355 (+276)** | **395 (+332)** | 71 (-8) \* | 64 (+1) |
| 13750 | 68 | 63 | 57 (-11) NR \* | 63 (+0) NR | **358 (+290)** \* | **348 (+285)** | 69 (+1) | 69 (+6) |

### Database stall

| Moment (ms) | Normal: 1 | Normal: 2 | No pool size: 1 | No pool size: 2 | No timeout: 1 | No timeout: 2 | Unused control: 1 | Unused control: 2 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 0 | 261 | 254 | 262 (+1) | 258 (+4) | 256 (-5) | 251 (-3) | 260 (-1) | 251 (-3) |
| 100 | 247 | 258 | 252 (+5) | 261 (+3) | 264 (+17) | 258 (+0) | 261 (+14) | 260 (+2) |
| 200 | 260 \* | 257 | 250 (-10) \* | 259 (+2) | 262 (+2) \* | 264 (+7) | 264 (+4) \* | 256 (-1) |
| 300 | 254 | 253 | 247 (-7) | 262 (+9) | 262 (+8) | 260 (+7) | 257 (+3) | 260 (+7) |
| 400 | 259 | 258 | 245 (-14) | 263 (+5) | 253 (-6) | 255 (-3) | 259 (+0) | 257 (-1) \* |
| 500 | 264 | 260 | 260 (-4) | 261 (+1) | 263 (-1) | 259 (-1) | 265 (+1) | 259 (-1) |
| 600 | 262 | 239 | 252 (-10) | 261 (+22) | 251 (-11) | 261 (+22) | 244 (-18) | 257 (+18) |
| 700 | 263 | 265 | 263 (+0) | 256 (-9) | 264 (+1) | 264 (-1) \* | 257 (-6) | 260 (-5) |
| 800 | 255 | 263 | 259 (+4) | 254 (-9) | 257 (+2) | 256 (-7) | 254 (-1) | 245 (-18) |
| 900 | 260 | 260 | 259 (-1) | 239 (-21) \* | 257 (-3) | 250 (-10) | 264 (+4) | 262 (+2) |

## Did the frozen pod recover?

Seconds from the freeze until all 3 copies were ready again. "Never" means not before the
120 seconds of load ended.

| Moment (ms) | Normal: 1 | Normal: 2 | No liveness: 1 | No liveness: 2 |
| --- | --- | --- | --- | --- |
| 250 | 57.1 | 57.0 | never | never |
| 1750 | 59.6 | 60.6 | never | never |
| 3250 | 54.1 | 54.1 | never | never |
| 4750 | 62.6 | 57.4 | never | never |
| 6250 | 61.0 | 61.1 | never | never |
| 7750 | 59.6 | 59.6 | never | never |
| 9250 | 58.1 | 58.1 | never | never |
| 10750 | 56.6 | 60.5 | never | never |
| 12250 | 55.1 | 59.6 | never | never |
| 13750 | 53.6 | 53.5 | never | never |

- **What liveness does:** it gives up after 22 to 32 seconds, waits 30 seconds of grace
  period, then kills the frozen app and starts a new one.
- **Users hardly notice without it.** Affected requests differed by only -20 to +12, because
  the readiness probe had already taken the pod away from users. But one of the 3 copies is
  lost for good, and nobody is told. The affected-requests measure alone would have missed it.
- **What readiness does:** it takes the frozen pod away from users after 8 to 13 seconds.
  Without it, about a third of the requests fail until liveness restarts the pod.

## Was each setting really used?

| Setting | Proof | Batch 1 | Batch 2 |
| --- | --- | --- | --- |
| Liveness probe | the frozen pod was restarted after failed liveness checks | 10 of 10 | 10 of 10 |
| Readiness probe | the frozen pod left the Service while still frozen | 10 of 10 | 10 of 10 |
| `DB_POOL_SIZE` | all 10 connections in use; requests that do not need the locked table had to wait | 10 of 10 (100 to 119 requests) | 10 of 10 (93 to 120) |
| `REQUEST_TIMEOUT_MS` | requests stopped by the app after 5 seconds | 10 of 10 (100 per run) | 10 of 10 (100 per run) |

The first two are looked for in the normal copy, the last two in both copies.

## Quality of the runs

| | Batch 1 | Batch 2 |
| --- | --- | --- |
| Name | `20261226T082015` | `20261226T105414` |
| Seed | `8978f7a3` | `dbb47ceb` |
| Planned, done and valid | 80 | 80 |
| Invalid, failed or interrupted | 0 | 0 |
| Noisy, but valid and counted | 19 | 4 |
| Slipped by one check | 0 | 1 |
| New pod ready about 5 s late | 3 | 6 |
| Largest distance from the planned moment | 17 ms | 5 ms |
| Marker orders that survived | 80 | 80 |
| Every run | [CSV](evidence/20261226T082015.csv) | [CSV](evidence/20261226T105414.csv) |

- **The slipped run:** batch 2, run 51, the normal copy frozen at 4750 ms. It became ready
  slightly faster than usual, so it caught an earlier liveness check. Liveness gave up after
  22 seconds, not 32, and all copies were ready about 5 seconds sooner than in the other
  copies of that round. This is the limit [practice](PRACTICE-3B.md) had predicted.
  It changes no verdict: the pod recovered, and it left the Service at the usual check.
- **Ready about 5 seconds late** (batch 1: runs 54, 62, 77; batch 2: runs 10, 30, 31, 36, 51,
  63). The restart was on time. *Probable* cause: the new pod just missed its first readiness
  check and had to wait for the next. All recovered long before the end of the load.
- **The noisy runs.** Batch 1: 35, 47, 48, 55 to 65, 67, 68, 71, 72, 75. Batch 2: 26, 51,
  54, 76. In all of them programs waited for the disk for 1 to 6 seconds, and in 9 runs of
  batch 1 the CPU was also over 80% busy. Other programs were starting on the laptop then,
  which may be the cause. Batch 2 was much quieter and gave the same verdicts.
- **Same test:** all 160 runs have the same checksum of code, rules, chart, load and images:
  `cbabb612b53676d6416b2bc6095cc491180edbc12d63f3a32c7b0ed546370969`.
- **Recount:** a separate script counted all 160 raw logs (288,102 requests) again. Every
  number matched the saved results and the CSV files.
- **Not counted:** 38 practice runs, 4 trial runs and 2 interruption tests, all before batch 1.
  Practice found two mistakes in the timing of the freeze, which were fixed before the rules
  were frozen.

## What this does not show

- **"NO EFFECT FOUND" is not "not needed".** It means: not seen in these tests.
- **Is 10 connections or 5 seconds a good value?** Not tested. Only the line was removed.
- **The probes' numbers were not tested**, such as "every 10 seconds, 3 failures". Only
  having the probe was compared with not having it.
- **One frozen pod of three.** Not tested: all pods frozen, or a pod that is only slow.
- **Probes can also do harm**, for example by restarting a pod that is only busy. These tests
  did not look for that.
- **Both batches used the same 10 moments**, on one laptop, with 20 requests per second.
- **Do not compare these counts with Phase 3A.** The failures, load times and limits differ.

## The decisions in simple words

- **Why a freeze?** A crashed app is restarted by Kubernetes without any probe. A frozen one
  looks alive, so only a probe can notice it.
- **Why a second measure?** With 3 copies, two can hide the loss of the third.
- **Why at least 40 more, and not 10?** Kubernetes sends each request to a random copy. Two
  identical copies often differ by 10. Here the unused control differed by up to 24, so a
  limit of 10 would have called it worse in some rounds.
- **Why not change the pool size to see an effect?** Then the test would judge another
  setting than the one in the file.
- **Why keep noisy and slipped runs?** Removing them after seeing the results would be
  choosing the results.
