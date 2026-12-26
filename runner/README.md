# Runner

Tests whether each setting of the sample app makes a difference. It removes one
setting from a temporary copy, sends users to it, breaks something, and compares
the result with a normal copy. There are two kinds of experiment:

- **`judge`** repeats the test in many rounds and gives a **verdict**: NEEDED, NO EFFECT
  FOUND or UNPROVEN. The [rules](VERDICT-RULES-V2.md) were written before the first real run.
- **Without a command**, every setting gets one run per failure. That shows
  differences only and gives **no verdict**, because one run is not enough evidence.

## Use it

The cluster must exist and the sample app must be deployed (`pnpm run setup`, then
`pnpm run deploy`). From the project folder:

```
pnpm run experiment --dry-run                        # show the plan and the time, change nothing
pnpm run experiment judge --practice                 # 2 rounds per failure, no verdict, about 30 minutes
pnpm run experiment judge                            # Phase 3B: 80 runs, about 2.5 hours, then verdicts
pnpm run experiment judge --experiment phase-3a      # the settings and failures of Phase 3A
pnpm run experiment judge --resume <batch>           # continue after an interruption
pnpm run experiment judge <batch>                    # judge a finished batch again
pnpm run experiment judge <batch> --rules 2          # only show what rules version 2 would say
pnpm run experiment                                  # one run per setting and failure, 30 runs
pnpm run experiment --setting replicas               # one setting, plus the normal copy
pnpm run experiment --failure crash                  # one failure: none, gentle, crash, freeze or stall
pnpm run experiment report                           # print the newest results again
pnpm run experiment cleanup                          # remove leftovers of a killed runner
pnpm run experiment import                           # fill the results database from the raw files
```

The [website](../web/README.md) can also start tests of one setting in one failure. Their batch names
start with `web-`, and their CSV stays beside the raw files instead of in `evidence/`.

Do not use the laptop for heavy work during an experiment. The runner keeps it awake,
even with the lid closed (`systemd-inhibit`). Keep it plugged in.

Tests of the runner itself: `pnpm --filter runner test`.

## One run, step by step

1. Create a labelled temporary namespace and install a fresh copy without the
   setting. Prove from the installed YAML that nothing else is different.
2. Ask every copy directly whether it is ready. Kubernetes cannot be trusted here:
   without a readiness probe it says "ready" before the app can work.
3. Write a marker order straight into this copy's own database. The app cannot be used
   for this, because one of the controls makes it refuse new orders.
4. Start the load test: 20 requests per second on the API, both pages and the order form.
   It lasts 90 seconds, 120 for a freeze and 60 for a stall.
5. After about 30 seconds, cause the failure in the app pod whose name comes first.
   `judge` does this at an exact moment, which the node's own log confirms.
6. Read the marker order back, save all raw files, then store the run in the
   results database.
7. Delete the namespace, whatever happened.

## The failures

- **none:** nothing is broken.
- **gentle:** the pod is deleted. The app is told to stop and finishes its work.
- **crash:** the app is killed with SIGKILL and cannot do anything about it.
- **freeze:** the app is paused with SIGSTOP: alive, but it does not answer. The runner never
  unpauses it. It counts only if the process was stopped every time it was looked at.
- **stall:** the `orders` table is locked for 15 seconds, so requests that need it wait. The
  database ends the lock itself, even if the runner is killed.


Linux protects process 1 of a container from a SIGKILL sent from inside that
container. So the runner kills it from the kind node, where the app is an ordinary
process. In the same step it checks that the process belongs to exactly this pod.
A crash run counts only if Kubernetes reports exit code 137 (128 + signal 9), one
restart, no out-of-memory, and the log shows no clean shutdown.

## Was the setting really used?

If a test never puts a setting to work, removing it changes nothing. That says
something about the test, not about the setting. So each run records:

| Setting | Counts as "used" when |
| --- | --- |
| Memory limit | the kernel's counters show that the app hit the limit |
| CPU limit | the kernel's counters show that the limit slowed the app during the load |
| Liveness probe | it restarted a copy |
| Readiness probe | a running copy was held back from traffic during the load |
| Replicas | a copy was lost during the load |
| `DB_POOL_SIZE` | one copy used all its connections (counted once a second) |
| `REQUEST_TIMEOUT_MS` | a request reached the time limit |
| `CONTROL_ORDERS_ENABLED` | new orders were sent |
| `CONTROL_UNUSED` | both pages, the form and the whole API gave a correct answer |

"Unknown" means the evidence is missing. "Not used" never means "not needed".

## Valid, invalid or failed

- **valid:** the run finished and its evidence is complete.
- **invalid:** it finished, but the test equipment had a problem, so do not trust it.
- **failed:** it did not finish.

A reason is always stored. A run that is not valid is kept and repeated once, then the
runner continues. A surprising result is still valid.

Results of a gentle removal are marked **timing-sensitive**: a few hundredths of a
second decide whether there is an outage.

## Results

- **Raw files first:** `results/<batch>/<run>/` has every request, logs, events,
  kernel counters, the laptop's load and `run.json`. Git ignores this folder.
- **Then PostgreSQL:** a container `configjury-results-db` on `127.0.0.1:55432`, with
  its own volume `configjury-results-data`. The random password is in `runner/.env`,
  which Git ignores. If the database is down, the experiment continues, and `import`
  adds the results later. Tables: `batches`, `runs`, `setting_usage`, `verdicts`.
- **For Git:** `evidence/<batch>.csv` has one line for every run of a `judge` batch,
  also the invalid and interrupted ones.

```
docker exec -it configjury-results-db psql -U configjury -d configjury
```

## Nothing stays behind

- After success, failure, a timeout (8 minutes) or Ctrl+C, the runner deletes the
  namespace itself. Pressing Ctrl+C again does not stop that.
- Nothing can react to `kill -9`. The next start (or `cleanup`) removes the leftover
  namespace and marks the unfinished run as failed.
- It removes only namespaces that have the label `configjury.dev/managed-by=runner`
  **and** a name starting with `configjury-run-`, and only in `kind-configjury`.
- A lock allows one runner at a time. Linux gives its name to one process in a single step, and takes it
  back when that process ends. The file `results/.lock` only says which process has it.

## Design in simple words

- **Controls: test the tester.** `CONTROL_ORDERS_ENABLED` is known to matter and
  `CONTROL_UNUSED` is known to do nothing. If the tool gets one of them wrong, its other
  verdicts cannot be trusted either. The code does not know their names.
- **Rules before results.** If you choose a limit after seeing the numbers, you can
  prove anything. So the rules are a file with a version and a checksum.
- **Compare inside a round.** All versions of a round fail at the same moment, minutes
  apart. If the laptop slowly gets busier, it affects all of them.
- **Random order, saved seed.** If the normal copy always came first, "first" could be
  the reason for a difference. The seed makes the same order possible again.
- **Different moments.** Phase 2 showed that a tenth of a second can decide between an
  outage and none. Testing one moment only would give one answer, but not the whole one.
- **The verdict is one small function.** It gets numbers and gives a verdict, so it is
  easy to test without a cluster.
- **"I don't know" is a verdict.** UNPROVEN is better than a guess.
- **One change at a time.** If two things differ, you cannot tell which one mattered.
- **Provably the same test.** Checksums of the runner, load test, chart, config and
  images are saved first and checked again before every run. A change stops the batch.
- **One run at a time.** Two copies would compete for the laptop.
- **A normal copy for each failure.** A crash is compared with a crash.
- **Settings live in `settings.yaml`, not in the code.** The runner checks each path
  against the chart, so a typo stops it instead of quietly testing nothing.
- **Files are the original, the database is a copy.** Files survive a broken database.
- **No build step.** Node.js runs the TypeScript files directly.
  `pnpm --filter runner typecheck` checks the types.

## More

- Verdict rules: [version 2](VERDICT-RULES-V2.md) and [version 1](VERDICT-RULES.md)
- [Results of Phase 3B: verdicts](REPORT-3B.md) and [what its practice showed](PRACTICE-3B.md)
- [Results of Phase 3A: verdicts](REPORT-3A.md)
- [Results of Phase 2: differences](REPORT.md)
- [Notes for Phase 3](PHASE-3-NOTES.md)
