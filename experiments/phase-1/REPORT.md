# Phase 1: what does `replicas: 3` protect?

<!-- expected:start -->
## Expected result (written before the first real run, not changed since)

This is the prediction from the approved plan:

- **3 copies (normal):** no or very few failed requests.
- **1 copy (`replicas` removed):** every request fails for about 2 to 10 seconds.
- **Marker order:** survives in both, because the database is never touched.

**Known before the first real run:** I had already done short practice runs to
test the scripts (`results/practice-*`). With 1 copy they showed only about 0.25
seconds of failed requests, so the "2 to 10 seconds" above is probably wrong. I
am keeping it, because a prediction changed after seeing data is not a prediction.

**Rules fixed before the first real run**

- A run is invalid only if the test equipment breaks: k6 crashes, k6's own count
  does not match its log, the pod is deleted more than 1 second late, the database
  pod is replaced or restarted, or the results cannot be collected. A surprising
  result is never a reason to repeat a run. Invalid runs are kept.
- A request fails if the status or the content is wrong, or if there is no answer
  within 6 seconds.
- If the 1-copy run without a failure has failed or dropped requests, the load is
  too heavy, and the test stops there.
- One measure was added after practice: successful requests slower than 500 ms.
  Practice showed about 14 such requests, which p50 and p95 do not reveal.
<!-- expected:end -->

## Correction, 2026-12-25 (added during Phase 2)

**After a gentle removal, 1 copy gave either about 1 second of outage or none,
depending on timing.** The text below says that 1 copy always had about 1 second of
outage. That is what these runs showed, but it is not always true.

About 1.1 seconds after the deletion, Kubernetes updates the network rules, and the
new pod becomes ready at almost the same moment. If the pod is ready just before the
update, nobody notices anything. If it is ready just after, nobody can be served
until the next update, 1 second later.

Later runs with this same script sometimes gave no outage. Once, with the deletion moved
by 0.12 seconds, the outage lasted about 4 seconds. The measurements are in the [Phase 2 report](../../runner/REPORT.md).
The original results and text below are unchanged.

## Answer: what does `replicas: 3` protect?

**It protects users from a gap in service when one app copy is removed.** With 3
copies, no request failed. With 1 copy, there was about 1 second when nobody could
be served, in all three runs.

It did not make the app faster, and it did not protect the orders. Those are in
the database, which has only one copy in both versions.

This was a **gentle** removal, not a sudden crash. See the limits below.

## Results

1,800 or 1,801 requests per run, at 20 per second for 90 seconds, on 2026-12-25.
"Slow" means successful, but slower than 500 ms. The response times cover
successful requests only.

| Run | Copies | Pod deleted? | Requests | Failed | Dropped | Failed % | Slow | p50 ms | p95 ms | p99 ms | Max ms | First to last failure | All copies ready again | Marker order survived |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 3 | no | 1801 | 0 | 0 | 0.00% | 0 | 1.6 | 3.3 | 3.8 | 18.5 | none failed | - | yes |
| 2 | 1 | no | 1801 | 0 | 0 | 0.00% | 0 | 1.5 | 3.1 | 3.6 | 6.6 | none failed | - | yes |
| 3 | 3 | yes | 1801 | 0 | 0 | 0.00% | 0 | 1.6 | 3.3 | 3.8 | 30.4 | none failed | 1.18 s | yes |
| 4 | 1 | yes | 1801 | **6** | 0 | 0.33% | **14** | 1.6 | 3.3 | 4.3 | 1061.9 | 0.25 s | 1.16 s | yes |
| 5 | 3 | yes | 1801 | 0 | 0 | 0.00% | 0 | 1.6 | 3.4 | 3.9 | 14.6 | none failed | 1.16 s | yes |
| 6 | 1 | yes | 1800 | **6** | 0 | 0.33% | **14** | 1.6 | 3.3 | 4.9 | 1066.1 | 0.25 s | 1.17 s | yes |
| 7 | 3 | yes | 1801 | 0 | 0 | 0.00% | 0 | 1.6 | 6.5 | 10.6 | 495.6 | none failed | 1.15 s | yes |
| 8 | 1 | yes | 1801 | **6** | 0 | 0.33% | **14** | 1.6 | 3.2 | 4.8 | 1061.0 | 0.25 s | 1.17 s | yes |

All 8 runs were valid and none was repeated. No log showed data loss: each run had
the one normal `Created new, empty database tables` line and no `DATA LOSS` warning.
[chart-diff.txt](chart-diff.txt) shows that `replicas: 3` is the only difference.

## What happened with 1 copy

Seconds after the deletion, the same in runs 4, 6 and 8:

- **0 to 1.1:** everything still worked. The deleted pod's log shows a normal
  shutdown, in which our app keeps serving for 2 more seconds.
- **1.1 to 1.35:** 6 requests were refused at once. The network rules no longer
  pointed to the old pod, and did not yet point to the new one.
- **1.4 to 2.05:** 14 requests got no reply, tried again 1 second later, and then
  succeeded. Users would see a page that hangs for a second.
- **From 2.1:** normal again.

So the real outage was about **1 second and 20 requests**, not 0.25 seconds and 6.

**Why always exactly 6 and 14?** Linux limits how often it sends "refused" replies
to one sender: a burst of 6 here, then silence. The node's counter of suppressed
replies (`IcmpOutRateLimitHost`) stood at 70: 14 for each of the 5 one-copy failure
runs, including 2 practice runs. The split between failed and slow comes from
Linux, not from our app.

## Compared with the expected result

- **3 copies:** as expected, no failures.
- **1 copy: my prediction was wrong.** I expected 2 to 10 seconds of failures. The
  outage was about 1 second, because the new pod was ready in about 1.2 seconds
  and the old one kept serving for the first 1.1.
- **Marker order:** as expected, it survived every time.

## Surprises

- **The usual percentiles hide the outage.** In runs 4, 6 and 8, p50 and p95 match
  the runs without a failure, and p99 is only about 1 ms higher. Only about 0.8% of
  the successful requests were slow, so even p99, which ignores the slowest 1%,
  misses them. The maximum shows them: over 1,000 ms.
- **Run 7 (3 copies) had slower new orders for its first 58 seconds. The cause is
  unknown.**
  - 126 requests took longer than 5 ms, against 1 to 8 in the other runs with no
    outage. 121 of them were new orders. Reads were almost unaffected.
  - Before second 59, 121 of 236 new orders took longer than 5 ms (median 5.3 ms).
    After it, none of 124 did (median 2.9 ms). This raised p95 from about 3.3 to
    6.5 ms and p99 to 10.6 ms. The slowest took 495.6 and 247.8 ms, about 18
    seconds after the deletion.
  - The pod deletion did not start it: it was there from the first second, and 63
    of the 121 slow orders came before the deletion.
  - Only requests that write to the database were slow, so slow disk writes on the
    shared laptop are possible. That is a guess: disk activity was not recorded, and
    the system log showed nothing for that minute.
  - No request failed, and the run stays valid under the rules fixed beforehand.
  - *Correction:* an earlier version of this report mentioned only the two slowest
    orders. Two requests cannot move p95; about 90 must be slower.
- **"Ready again" is not "users are fine again".** The new pod was ready after
  about 1.2 seconds, but requests were affected until about 2.1.

## Limits of this test

- **Not a sudden crash.** Even a force-delete let the app shut down cleanly. In a
  real crash, 1 copy would probably fail from the first moment, and 3 copies might
  also lose some requests until Kubernetes notices. Neither was tested.
- **One node.** All copies ran on one machine. This says nothing about losing a
  whole machine, where 3 copies on one node would not help.
- **Best case for recovery.** The image was already on the node and the app starts
  in about a second. A slow-starting app would make the 1-copy outage longer.
- **Light load.** 1 copy handled it easily. Whether 3 copies are needed for more
  traffic was not tested.
- **Three similar runs.** They show the result repeats on this laptop, not how much
  it varies elsewhere. The deletion always came at the same moment of the load.
- **Shared laptop.** Other clusters and the original sample app were also running.

## Repeat one run

The cluster must exist and the sample app must be deployed (`pnpm run setup`, then
`pnpm run deploy`). k6 runs inside the cluster, so you do not need to install it.
From the project folder:

```
node experiments/phase-1/run.mjs test kill      # 1 copy, delete a pod: about 2 minutes
node experiments/phase-1/summarize.mjs          # numbers for all runs
```

Use `normal` for 3 copies and `none` for no failure. Add `--practice` for a
30-second trial, which is kept apart from the real runs. Each run gets a new
folder, so nothing is overwritten. The temporary namespace is deleted at the end,
also after Ctrl+C. Do one run at a time; the script refuses a second one.

What a run does: install a fresh copy, place a marker order, start the load,
force-delete the first app pod by name after 30 seconds, wait for the load to end,
read the marker order back, search all logs, save the results and clean up.

To make the chart comparison again:

```
diff <(helm template sample-app sample-app/chart --set-string app.image.tag=x) \
     <(helm template sample-app sample-app/chart --set-string app.image.tag=x --set app.replicas=null)
```

## Design decisions

- **Load from inside the cluster.** A port-forward connects to one pod. Deleting
  that pod would break the tunnel and look like an outage even with 3 copies.
- **Constant arrival rate.** Real users do not wait for each other. If k6 waited for
  slow answers, a broken app would get less traffic and look better than it is.
- **A new connection per request.** Otherwise requests could stay with one copy.
- **One copy at a time, alternating.** Both versions get the same laptop conditions,
  and a slow change over time would not affect only one group.
- **Response time includes connecting.** k6's main number leaves it out and would
  have hidden the 1-second waits.

## Raw results

`results/` has one folder per run: every request (`k6.txt`), the k6 summary, pod
changes, events, logs, the installed YAML and the marker order.

- `practice-*` are short trials and are not in the table. `practice-02` is marked
  invalid on purpose: it tested Ctrl+C. `practice-01` to `-03` contain an `ms` value
  that counted connection time twice. The summary ignores it and uses the raw parts.
- `locked-before-runs.txt` has checksums of the expected result, the load script, the
  Job and the run script, taken before run 1. To check the expected result:
  `sed -n '/^<!-- expected:start/,/^<!-- expected:end/p' experiments/phase-1/REPORT.md | sha256sum`
