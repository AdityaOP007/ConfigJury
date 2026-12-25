# Phase 2: results of the runner

One command did all 24 planned runs on 2026-12-25 (batch `20261225T135552`, 44 minutes).
**All 24 were valid. None had to be repeated.**

This page shows **differences only and gives no verdict**. There is one run per case,
which is not enough to call any setting needed or not needed.

## The differences that stand out

- **`replicas` removed, sudden crash:** 26 failed and 14 slow requests, against 6 failed
  in the normal copy. Users were affected for 1.95 seconds instead of 0.65.
- **`replicas` removed, gentle removal:** no difference in this run. This is misleading.
  At another moment the same test gives an outage: see "The timing question" below.
- **Every other setting:** 0 failed requests without a failure and after a gentle
  removal. After a crash, 4 to 9 failed requests against 6 in the normal copy. Six runs
  that all had 3 copies already differ that much, so these numbers show no clear
  difference.
- **`readiness-probe` removed:** Kubernetes called all copies ready sooner (0.38 instead
  of 1.10 seconds after a gentle removal, 1.08 instead of 2.07 after a crash). Without
  the probe, "ready" only means "started", so this is not a faster recovery.
- **3 copies do not prevent every failure:** in a sudden crash the normal copy also
  lost 6 requests.
- The marker order survived in all 24 runs, and no log showed data loss.

## What this test could not show

Four settings were never put to work in any run, and one only for a moment:

- **Memory limit:** the app used about 30 MB of 256 MB.
- **Liveness probe:** no failure here makes the app hang.
- **`DB_POOL_SIZE` and `REQUEST_TIMEOUT_MS`:** one connection of 10 was used, and no
  request came near 5 seconds. Their values also equal the app's defaults.
- **CPU limit:** it only slowed a new or restarted copy for a moment while it started.
  The table for gentle removal says "not used" because it looks at the normal copy,
  where that happened 0 times. It happened in all 6 other runs that had the limit.

So this experiment says nothing about whether these settings are needed.

## Results

### No failure

In brackets: the difference from the normal copy. One run per row, so small differences can be chance.

| Removed setting | Requests | Failed | Slow | Dropped | p50 ms | p95 ms | p99 ms | Max ms | Users affected for (s) | Marker order survived | Run |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **nothing (normal)** | 1801 | 0 | 0 | 0 | 1.6 | 3.3 | 3.8 | 11.3 | nobody | yes | valid |
| memory-limit | 1801 | 0 | 0 | 0 | 1.6 | 3.3 | 3.9 (+0.1) | 29.7 (+18.4) | nobody | yes | valid |
| cpu-limit | 1801 | 0 | 0 | 0 | 1.6 | 3.3 | 3.8 | 9.9 (-1.4) | nobody | yes | valid |
| liveness-probe | 1801 | 0 | 0 | 0 | 1.6 | 3.2 (-0.1) | 3.8 | 10.6 (-0.7) | nobody | yes | valid |
| readiness-probe | 1801 | 0 | 1 (+1) | 0 | 1.7 (+0.1) | 3.4 (+0.1) | 4.6 (+0.8) | 660.9 (+649.6) | 0.00 | yes | valid |
| replicas | 1800 | 0 | 0 | 0 | 1.5 (-0.1) | 3.1 (-0.2) | 3.5 (-0.3) | 4.3 (-7.0) | nobody | yes | valid |
| db-pool-size | 1801 | 0 | 0 | 0 | 1.6 | 3.3 | 3.7 (-0.1) | 16.3 (+5.0) | nobody | yes | valid |
| request-timeout | 1801 | 0 | 0 | 0 | 1.6 | 3.4 (+0.1) | 3.9 (+0.1) | 9.1 (-2.2) | nobody | yes | valid |

Was each setting really used?

| Setting | In the normal copy | Evidence | Used in the other runs that had it |
| --- | --- | --- | --- |
| memory-limit | not used | the limit (256Mi) was hit 0 times; most memory used by one copy: 30 MB | 0 of 6 |
| cpu-limit | not used | the limit (500m) slowed the app 0 times during the load, 0 ms in total | 0 of 6 |
| liveness-probe | not used | it restarted 0 copies; events with a failed liveness check: 0 | 0 of 6 |
| readiness-probe | not used | during the load it held traffic back from 0 running copies | 0 of 6 |
| replicas | not used | no copy was lost during the load | 0 of 6 |
| db-pool-size | not used | most connections used by one copy: 1 of 10. The app's own default is the same value, so removing the setting changes nothing | 0 of 6 |
| request-timeout | not used | requests that reached 5000 ms: 0; slowest: 11 ms. The app's own default is the same value, so removing the setting changes nothing | 0 of 6 |

### Gentle removal

**Timing-sensitive:** after a gentle removal, a few hundredths of a second decide whether there is an outage. One run cannot settle any row here.

In brackets: the difference from the normal copy. One run per row, so small differences can be chance.

| Removed setting | Requests | Failed | Slow | Dropped | p50 ms | p95 ms | p99 ms | Max ms | Users affected for (s) | All copies ready again (s) | Marker order survived | Run |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **nothing (normal)** | 1801 | 0 | 0 | 0 | 1.6 | 3.4 | 4.0 | 11.1 | nobody | 1.10 | yes | valid, **timing-sensitive** |
| memory-limit | 1800 | 0 | 0 | 0 | 1.6 | 3.4 | 4.0 | 16.7 (+5.6) | nobody | 1.09 (-0.01) | yes | valid, **timing-sensitive** |
| cpu-limit | 1801 | 0 | 0 | 0 | 1.6 | 3.4 | 4.0 | 13.1 (+2.0) | nobody | 1.09 (-0.01) | yes | valid, **timing-sensitive** |
| liveness-probe | 1800 | 0 | 0 | 0 | 1.6 | 3.3 (-0.1) | 4.0 | 13.3 (+2.2) | nobody | 1.12 (+0.02) | yes | valid, **timing-sensitive** |
| readiness-probe | 1801 | 0 | 0 | 0 | 1.6 | 3.3 (-0.1) | 3.8 (-0.2) | 30.8 (+19.7) | nobody | 0.38 (-0.72) | yes | valid, **timing-sensitive** |
| replicas | 1800 | 0 | 0 | 0 | 1.6 | 3.2 (-0.2) | 3.7 (-0.3) | 10.3 (-0.8) | nobody | 1.14 (+0.04) | yes | valid, **timing-sensitive** |
| db-pool-size | 1800 | 0 | 0 | 0 | 1.6 | 3.3 (-0.1) | 3.8 (-0.2) | 18.2 (+7.1) | nobody | 1.12 (+0.02) | yes | valid, **timing-sensitive** |
| request-timeout | 1801 | 0 | 0 | 0 | 1.6 | 3.3 (-0.1) | 3.8 (-0.2) | 10.6 (-0.5) | nobody | 1.11 (+0.01) | yes | valid, **timing-sensitive** |

Was each setting really used?

| Setting | In the normal copy | Evidence | Used in the other runs that had it |
| --- | --- | --- | --- |
| memory-limit | not used | the limit (256Mi) was hit 0 times; most memory used by one copy: 30 MB | 0 of 6 |
| cpu-limit | not used | the limit (500m) slowed the app 0 times during the load, 0 ms in total | 6 of 6 |
| liveness-probe | not used | it restarted 0 copies; events with a failed liveness check: 0 | 0 of 6 |
| readiness-probe | used | during the load it held traffic back from 1 running copy | 6 of 6 |
| replicas | used | one copy was lost during the load | 6 of 6 |
| db-pool-size | not used | most connections used by one copy: 1 of 10. The app's own default is the same value, so removing the setting changes nothing | 0 of 6 |
| request-timeout | not used | requests that reached 5000 ms: 0; slowest: 11 ms. The app's own default is the same value, so removing the setting changes nothing | 0 of 6 |

### Sudden crash

In brackets: the difference from the normal copy. One run per row, so small differences can be chance.

| Removed setting | Requests | Failed | Slow | Dropped | p50 ms | p95 ms | p99 ms | Max ms | Users affected for (s) | All copies ready again (s) | Exit code, restarts | Marker order survived | Run |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **nothing (normal)** | 1800 | 6 | 0 | 0 | 1.6 | 3.5 | 4.0 | 17.0 | 0.65 | 2.07 | 137, 1 | yes | valid |
| memory-limit | 1801 | 9 (+3) | 0 | 0 | 1.6 | 3.3 (-0.2) | 3.9 (-0.1) | 22.7 (+5.7) | 0.60 | 2.05 (-0.02) | 137, 1 | yes | valid |
| cpu-limit | 1801 | 8 (+2) | 0 | 0 | 1.6 | 3.3 (-0.2) | 3.9 (-0.1) | 12.1 (-4.9) | 0.75 | 2.07 | 137, 1 | yes | valid |
| liveness-probe | 1800 | 4 (-2) | 0 | 0 | 1.6 | 3.4 (-0.1) | 4.0 | 17.3 (+0.3) | 0.40 | 2.04 (-0.03) | 137, 1 | yes | valid |
| readiness-probe | 1800 | 7 (+1) | 0 | 0 | 1.6 | 3.3 (-0.2) | 3.8 (-0.2) | 18.3 (+1.3) | 0.75 | 1.08 (-0.99) | 137, 1 | yes | valid |
| replicas | 1801 | 26 (+20) | 14 (+14) | 0 | 1.6 | 3.2 (-0.3) | 4.8 (+0.8) | 1070.4 (+1053.4) | 1.95 | 2.06 (-0.01) | 137, 1 | yes | valid |
| db-pool-size | 1801 | 5 (-1) | 0 | 0 | 1.6 | 3.4 (-0.1) | 4.2 (+0.2) | 13.0 (-4.0) | 0.80 | 2.07 | 137, 1 | yes | valid |
| request-timeout | 1800 | 5 (-1) | 0 | 0 | 1.6 | 3.4 (-0.1) | 4.0 | 12.9 (-4.1) | 0.50 | 2.07 | 137, 1 | yes | valid |

Was each setting really used?

| Setting | In the normal copy | Evidence | Used in the other runs that had it |
| --- | --- | --- | --- |
| memory-limit | not used | the limit (256Mi) was hit 0 times; most memory used by one copy: 31 MB | 0 of 6 |
| cpu-limit | used | the limit (500m) slowed the app 2 times during the load, 2 ms in total | 6 of 6 |
| liveness-probe | not used | it restarted 0 copies; events with a failed liveness check: 0 | 0 of 6 |
| readiness-probe | used | during the load it held traffic back from 1 running copy | 6 of 6 |
| replicas | used | one copy was lost during the load | 6 of 6 |
| db-pool-size | not used | most connections used by one copy: 1 of 10. The app's own default is the same value, so removing the setting changes nothing | 0 of 6 |
| request-timeout | not used | requests that reached 5000 ms: 0; slowest: 17 ms. The app's own default is the same value, so removing the setting changes nothing | 0 of 6 |

### Failures and problems

- 20261225T135552/17-crash-normal: 6 x status 0: dial: connection refused
- 20261225T135552/18-crash-memory-limit: 9 x status 0: dial: connection refused
- 20261225T135552/19-crash-cpu-limit: 8 x status 0: dial: connection refused
- 20261225T135552/20-crash-liveness-probe: 4 x status 0: dial: connection refused
- 20261225T135552/21-crash-readiness-probe: 7 x status 0: dial: connection refused
- 20261225T135552/22-crash-replicas: 26 x status 0: dial: connection refused
- 20261225T135552/23-crash-db-pool-size: 5 x status 0: dial: connection refused
- 20261225T135552/24-crash-request-timeout: 5 x status 0: dial: connection refused

"Not used" means this test never put the setting to work. It does not mean the setting is not needed.

### One odd request

In run 5 (readiness probe removed, no failure), one order took 661 ms, and two others
413 and 163 ms, about 11 seconds after the start of the load. In those same two seconds
the laptop's programs waited 114 and 169 ms for the disk, against 1 to 5 ms normally.
Only new orders, which write to the disk, were that slow. So a short disk delay is the
likely cause, not the missing probe. Phase 1's run 7 looked similar, but no disk
data was recorded then.

## The same test every time

Saved before run 1 and checked again before every run:

- Overall checksum: `3daf1e0c3a0430ec5d33201633517295e829d1f08a26ac39c6b8c748372831a7`
- Sample app image `f12f0f376eac`, on the node `sha256:2cb127f5c664098b05e57bddace4cc2c6159d02c82d39cc640d5b920cab63ffa`
- k6 `2.4.0`, on the node `sha256:6d08a99453a19788507ace498410a0a78ec1c00a6e710bb1b23cf49c4a9c084a`
- PostgreSQL `16.9-alpine3.20`, on the node `sha256:cb295c20d6c83e678c3047bcdbbcc76441a8bd33f277dec8c406f550a4861585`

The checksums of the single files are in `results/20261225T135552/inputs.json`.

## The timing question

### The problem

Before the experiment, `replicas` with gentle removal was compared with Phase 1. The
rule was fixed beforehand: "similar" means 10 to 40 failed or slow requests with 1 copy.
Phase 1 always had 20. The runner had **0**, so it was **not similar**. In total, Phase 1's
script gave the outage in 11 of 12 runs and the runner in 0 of 12.

### The cause

After the only pod is deleted, two things race:

1. **The network rules change about 1.1 seconds after the deletion.** Until then the old
   pod still answers, because it is shutting down cleanly.
2. **The new pod is reported ready on a one-second beat.** The time from the first pod
   being reported ready to the new pod being reported ready was a whole number of
   seconds plus a small constant: 12.02 to 12.03 seconds in every short run of both
   scripts, and 32.06 in every long one.

So what matters is where the deletion falls within that beat:

| Deletion, after the first pod was ready | New pod ready, after the deletion | Failed or slow requests |
| --- | --- | --- |
| Phase 1's script: about 10.94 to 10.98 s | 1.05 to 1.08 s, too late for the update | 20 or 21 |
| Runner: about 11.08 to 11.11 s | 0.92 to 0.94 s, in time | 0 |

Both scripts wait exactly the same time between the start of the load and the deletion.
But between "the app is ready" and "the load starts", the runner does more. Those extra
steps moved its deletion by about 0.1 seconds, always in the same direction. This is why
the results were so regular.

**The test of this explanation:** the deletion was moved by 0.12 seconds, 3 runs each.

| Script | Before | After moving the deletion |
| --- | --- | --- |
| Runner, 0.12 s earlier | 0 | **20, 20, 20** |
| Phase 1's script, 0.12 s later | 20 or 21 in most runs | **0, 76, 0** |

### A third outcome: a longer outage

The run with 76 (10 failed, 66 slow) was a surprise. The new pod was ready only after 5.3
seconds. Requests sent during 3.75 seconds were affected, and some waited 4.1 seconds.
The likely reason: the new app just missed the early check, so it had to wait for the
next regular one, and the chart's readiness probe runs every 5 seconds. This was seen
once and not investigated further.

So after a gentle removal, 1 copy gave **no outage, about 1 second, or once about 4
seconds**, depending on the moment of the deletion.

### What each script does before the deletion

The last change of the network rules for the app came 10.91 to 10.96 seconds before the
deletion in the runs with an outage, and 10.96 to 11.13 seconds in the runs without.

| Step | Phase 1's script | Runner |
| --- | --- | --- |
| After the install | reads the installed YAML and the pods once | the same, compares every field, and asks each copy directly if it is ready |
| Marker order | places it and reads it back | the same |
| Before the load | starts watching the pods | the same, and also reads the kernel's counters, opens a database session to count connections, and finds the app's process on the node |
| Load | starts k6, waits for its first request | the same |
| Last seconds before the deletion | checks the pods 4 times a second | the same, and once a second reads the kernel's counters and the laptop's load |
| Deletion | `kubectl delete --force`, a fixed time after the first request | the same |
| Right after | starts two `kubectl wait` programs | none |

### Ruled out

- **The runner's once-a-second measurements:** 4 runs with them and 4 without all gave 0.
- **The two `kubectl wait` programs:** adding them to the runner still gave 0, 0, 0.
  Removing them from Phase 1's script gave 0, 20, 20.
- **The rebuilt image as the main cause:** the images were not the same. Of Phase 1's 12
  script runs, 8 used the old image `a3434f8eaf1f` (outage in 8) and 4 the rebuilt one
  (outage in 3). All 12 runner runs used the rebuilt one (outage in 0). But on the same
  rebuilt image, moving the deletion was enough to switch the result.

### What is still not known

- Which of the runner's extra steps adds how much of the 0.1 seconds.
- Kubernetes' own code was not read. The beat is concluded from the node's logs.
- Whether the crash results also depend on the moment. They were not tested for it.

The diagnostic runs were made in a temporary copy of the project, with 15 to 30 seconds of
load. Their raw files are not kept. The runs in the tables above were not changed.

## Interruption tests

- **Ctrl+C during the load, pressed twice:** the namespace was deleted, no helper program
  was left, and the run was stored as failed: "stopped by SIGINT".
- **`kill -9` during the load:** the namespace stayed, as expected. The next start removed
  it and stored the run as failed: "the runner was killed before this run finished".
- Two decoy namespaces, one without the label and one with the label but another name,
  were left alone.
