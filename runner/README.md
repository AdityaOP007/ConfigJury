# Runner

Tests whether each setting of the sample app makes a difference. It removes one
setting from a temporary copy, sends users to it, breaks something, and compares
the result with a normal copy. It shows differences only. It gives **no verdict**,
because one run per case is not enough evidence.

## Use it

The cluster must exist and the sample app must be deployed (`pnpm run setup`, then
`pnpm run deploy`). From the project folder:

```
pnpm run experiment --dry-run                        # show the plan and the time, change nothing
pnpm run experiment                                  # all 24 runs, about 46 minutes
pnpm run experiment --setting replicas               # one setting, plus the normal copy
pnpm run experiment --failure crash                  # one failure: none, gentle or crash
pnpm run experiment report                           # print the newest results again
pnpm run experiment cleanup                          # remove leftovers of a killed runner
pnpm run experiment import                           # fill the results database from the raw files
```

Do not use the laptop for heavy work during an experiment.

## One run, step by step

1. Create a labelled temporary namespace and install a fresh copy without the
   setting. Prove from the installed YAML that nothing else is different.
2. Ask every copy directly whether it is ready. Kubernetes cannot be trusted here:
   without a readiness probe it says "ready" before the app can work.
3. Place a marker order.
4. Start the load test from Phase 1: 20 requests per second for 90 seconds.
5. After 30 seconds, cause the failure in the app pod whose name comes first.
6. Read the marker order back, save all raw files, then store the run in the
   results database.
7. Delete the namespace, whatever happened.

## The failures

- **none:** nothing is broken.
- **gentle:** the pod is deleted. The app is told to stop and finishes its work.
- **crash:** the app is killed with SIGKILL and cannot do anything about it.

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
  adds the results later. Tables: `batches`, `runs`, `setting_usage`.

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
- A lock file allows one runner at a time.

## Design in simple words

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

- [Results](REPORT.md)
- [Notes for Phase 3](PHASE-3-NOTES.md)
