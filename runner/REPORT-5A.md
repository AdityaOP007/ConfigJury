# Phase 5A: results on three apps

ConfigJury tested three apps, each described only by its `configjury.yaml`, by
[rules version 3](VERDICT-RULES-V3.md). The rules and limits were fixed before the first run.
Each test has 10 rounds of 3 copies: normal, a second identical normal copy, and one without the line.

| Test | Verdict | Clearly worse rounds | Extra affected requests | Biggest gap between the normal copies | Limit |
| --- | --- | --- | --- | --- | --- |
| podinfo: readiness probe, freeze | **NEEDED** | 10 of 10 | 161 to 256 | 25 | 70 |
| podinfo: `replicas`, sudden crash | **NEEDED** | 10 of 10 | 21 to 232 | 5 | 10 |
| ForgeFlow service: readiness probe, freeze | **NEEDED** | 10 of 10 | 132 to 213 | 26 | 70 |
| ForgeFlow service: `replicas`, sudden crash | **NEEDED** | 10 of 10 | 121 to 133 | 3 | 10 |
| Sample shop: `replicas`, sudden crash | **UNPROVEN** | 10 of 10 | 22 to 34 | 10 | 10 |

"Affected" means failed or slower than 500 ms.

## The sample shop is UNPROVEN, and stays so

Without `replicas`, the shop was clearly worse in all 10 rounds. But in round 1 the two normal copies had
0 and 10 affected requests. That gap reaches the limit of 10, and the rules then say: too noisy, no verdict.
The limit was not changed and the test was not repeated to get a nicer answer.
Phase 3A judged the same line NEEDED twice, by rules version 1, which had no second normal copy. Both
results are kept.

**Probable reason:** the limit assumes that a crashed copy still gets visitors for 0.5 seconds. In round 1 the
second normal copy refused connections for 1.0 second, and the first for no measurable time. The crash of round 1 comes at 0 ms,
exactly on the one-second beat of Kubernetes, so a few milliseconds may decide whether it is noticed at once or a second later.
A better rule would need a version 4, written before new runs. It must not be applied to these.

## Can the numbers be trusted?

- **Runs:** 150 of 150 planned runs are valid. 10 were noisy (slow disk), and are counted and marked \*.
- **Recount:** separate code counted all 150 raw logs again. Every number matched the CSV files.
- **Interrupted:** the laptop was restarted during run 2 of the shop's test. As the rules say, that run was kept
  and done again. The restart also brought a new Linux kernel (7.3.8, then 7.3.11). So in round 4, the copy without
  the line ran on the old kernel and both normal copies on the new one. The round that decided the verdict ran completely on the new one.
- **Two uneven podinfo rounds:** in rounds 2 and 9 the crashed copy was ready after about 12 seconds, not 2. podinfo is
  checked every 10 seconds, so it probably missed one check. The logs do not record the missed check.
- **Markers:** the saved item survived in every valid run of the shop and of ForgeFlow. podinfo saves nothing, so it has none.

## What was needed for the new apps

- Both new charts have the readiness probe built in, so it was removed from the final YAML.
- Both start 1 copy by default. The tests set 3, so they say that 1 is too few, not that 3 is right.
- In one practice run, a ForgeFlow copy restarted once while starting. No special code was added.

## Every round

In brackets: the difference from the normal copy. Bold: at or above the limit.

### podinfo: readiness probe, freeze

Batch `hand-podinfo-20261226T164515`, limit 70, noisy runs: 3.

| Round | Moment (ms) | Normal | Second normal | Line removed |
| --- | --- | --- | --- | --- |
| 1 | 250 | 239 | 219 (-20) | **435 (+196)** |
| 2 | 1750 | 227 | 216 (-11) | **388 (+161)** |
| 3 | 3250 | 207 | 199 (-8) | **394 (+187)** |
| 4 | 4750 | 190 | 192 (+2) | **376 (+186)** |
| 5 | 6250 | 186 \* | 187 (+1) | **400 (+214)** |
| 6 | 7750 | 177 | 164 (-13) | **378 (+201)** |
| 7 | 9250 | 172 | 184 (+12) | **428 (+256)** |
| 8 | 10750 | 232 | 207 (-25) \* | **432 (+200)** |
| 9 | 12250 | 222 | 207 (-15) | **409 (+187)** \* |
| 10 | 13750 | 232 | 217 (-15) | **407 (+175)** |

### podinfo: `replicas`, sudden crash

Batch `hand-podinfo-20261226T175913`, limit 10, noisy runs: 1.

| Round | Moment (ms) | Normal | Second normal | Line removed |
| --- | --- | --- | --- | --- |
| 1 | 0 | 1 | 1 (+0) | **22 (+21)** |
| 2 | 100 | 8 | 7 (-1) | **240 (+232)** |
| 3 | 200 | 9 | 4 (-5) | **38 (+29)** |
| 4 | 300 | 5 | 5 (+0) | **36 (+31)** |
| 5 | 400 | 4 | 5 (+1) | **34 (+30)** \* |
| 6 | 500 | 4 | 5 (+1) | **32 (+28)** |
| 7 | 600 | 5 | 5 (+0) | **30 (+25)** |
| 8 | 700 | 2 | 4 (+2) | **28 (+26)** |
| 9 | 800 | 3 | 0 (-3) | **226 (+223)** |
| 10 | 900 | 1 | 2 (+1) | **24 (+23)** |

### ForgeFlow service: readiness probe, freeze

Batch `hand-forgeflow-items-20261226T185604`, limit 70, noisy runs: 1.

| Round | Moment (ms) | Normal | Second normal | Line removed |
| --- | --- | --- | --- | --- |
| 1 | 250 | 217 | 213 (-4) | **360 (+143)** |
| 2 | 1750 | 191 | 200 (+9) | **368 (+177)** |
| 3 | 3250 | 175 | 191 (+16) | **388 (+213)** |
| 4 | 4750 | 171 | 174 (+3) | **376 (+205)** |
| 5 | 6250 | 177 | 203 (+26) | **387 (+210)** |
| 6 | 7750 | 180 | 176 (-4) | **392 (+212)** \* |
| 7 | 9250 | 172 | 188 (+16) | **370 (+198)** |
| 8 | 10750 | 222 | 218 (-4) | **354 (+132)** |
| 9 | 12250 | 211 | 203 (-8) | **359 (+148)** |
| 10 | 13750 | 204 | 184 (-20) | **382 (+178)** |

### ForgeFlow service: `replicas`, sudden crash

Batch `hand-forgeflow-items-20261226T201543`, limit 10, noisy runs: 2.

| Round | Moment (ms) | Normal | Second normal | Line removed |
| --- | --- | --- | --- | --- |
| 1 | 0 | 1 | 0 (-1) | **122 (+121)** |
| 2 | 100 | 6 | 7 (+1) | **139 (+133)** |
| 3 | 200 | 6 | 5 (-1) | **138 (+132)** |
| 4 | 300 | 5 | 7 (+2) | **136 (+131)** \* |
| 5 | 400 | 7 | 4 (-3) | **134 (+127)** |
| 6 | 500 | 6 | 4 (-2) | **132 (+126)** |
| 7 | 600 | 2 | 2 (+0) \* | **130 (+128)** |
| 8 | 700 | 3 | 2 (-1) | **128 (+125)** |
| 9 | 800 | 3 | 1 (-2) | **125 (+122)** |
| 10 | 900 | 1 | 3 (+2) | **124 (+123)** |

### Sample shop: `replicas`, sudden crash

Batch `hand-sample-shop-20261226T212024`, limit 10, noisy runs: 3.

| Round | Moment (ms) | Normal | Second normal | Line removed |
| --- | --- | --- | --- | --- |
| 1 | 0 | 0 | **10 (+10)** | **22 (+22)** |
| 2 | 100 | 9 | 8 (-1) | **40 (+31)** |
| 3 | 200 | 6 | 2 (-4) | **38 (+32)** |
| 4 | 300 | 8 | 3 (-5) \* | **36 (+28)** \* |
| 5 | 400 | 8 | 7 (-1) | **34 (+26)** |
| 6 | 500 | 4 | 3 (-1) | **31 (+27)** |
| 7 | 600 | 5 | 4 (-1) | **39 (+34)** |
| 8 | 700 | 4 | 4 (+0) \* | **28 (+24)** |
| 9 | 800 | 4 | 5 (+1) | **26 (+22)** |
| 10 | 900 | 1 | 0 (-1) | **24 (+23)** |
