# ConfigJury: Do We Still Need This Line?

Kubernetes apps collect settings over the years: limits, health checks, copy
counts, environment values. Often nobody knows which ones still matter.
ConfigJury finds out by experiment. It removes one setting from a temporary copy of
an app, puts that copy under load and failures, and compares it with a normal copy.

**Current state: Phase 5A.** ConfigJury can now test **other apps too**: each one is described by one small file
([how to add yours](projects/README.md)). A [website](web/README.md) shows the results, and can start new
tests and show them live (`pnpm run site`). The [runner](runner/README.md) repeats each test in many
rounds and gives a verdict by [fixed rules](runner/VERDICT-RULES-V3.md). All 9 settings of
the sample app have one now ([Phase 3A](runner/REPORT-3A.md),
[Phase 3B](runner/REPORT-3B.md)):

| Setting | Verdict |
| --- | --- |
| `replicas` | NEEDED (for crashes; for gentle removals it depends on the moment) |
| `CONTROL_ORDERS_ENABLED`, known to matter | NEEDED |
| Liveness probe | NEEDED (without it, a frozen pod never recovers) |
| Readiness probe | NEEDED (without it, a frozen pod keeps getting users) |
| `DB_POOL_SIZE` | NO EFFECT FOUND (the line repeats the app's default) |
| `REQUEST_TIMEOUT_MS` | NO EFFECT FOUND (the line repeats the app's default) |
| `CONTROL_UNUSED`, known to do nothing | NO EFFECT FOUND |
| Memory limit, CPU limit | UNPROVEN (not tested yet) |

**Results on three apps** ([Phase 5A](runner/REPORT-5A.md), stricter rules): podinfo and a ForgeFlow service need their readiness
probe and `replicas`. For the sample shop's `replicas`, the new test was too noisy: UNPROVEN. The table above keeps the older verdict.

Earlier results: [Phase 1, by hand](experiments/phase-1/REPORT.md) and
[Phase 2, one run per setting](runner/REPORT.md).

## What is here

- `sample-app/`: a small shop app and its Helm chart ([details](sample-app/README.md))
- `projects/`: one folder for each app that can be tested ([add your own](projects/README.md))
- `scripts/`: setup, deploy, open, check and teardown
- `experiments/`: experiments done by hand, with their raw results
- `runner/`: the command-line runner
- `api/`: reads the saved results, and cannot change them ([details](api/README.md))
- `web/`: the website ([details](web/README.md))

## What you need

**Linux only.** ConfigJury was built and tested on Fedora Linux with Bash. You need these tools: Docker (running), Node.js 22.18 or newer,
pnpm, kubectl, kind and Helm. The load test tool k6 runs inside the cluster, so you do
not need to install it.

**Windows and macOS are not supported.** The failures work on processes of the cluster's node, and the
runner reads counters of the Linux kernel.

## Set up and run

```
pnpm install
pnpm run setup      # create the "configjury" cluster
pnpm run deploy     # build the image, load it, install the chart, wait
pnpm run app check sample-shop   # needed once before new tests, and after changes
pnpm run open       # keep this running, then open http://localhost:18080
```

Type `run` each time: plain `pnpm setup` and `pnpm deploy` are different commands
built into pnpm. Setup and deploy can be run again at any time. Run deploy again
after changing the app or the chart.

## Look at the results

```
pnpm run site        # results, and tests that you start yourself: http://127.0.0.1:4170
pnpm run site:demo   # saved results, no database or cluster: http://127.0.0.1:4171
```

## Test another app

```
pnpm run app init my-app --chart ../my-app/chart   # suggests projects/my-app/configjury.yaml
pnpm run app check my-app                          # proves that it can be tested
pnpm run app list                                  # all projects
```

[The guide](projects/README.md) explains each step. Only test projects that you trust, and only with test data.

## Check

```
pnpm run check
```

It prints PASS or FAIL for each of these:

1. All 3 app copies and the database are ready.
2. Both pages load.
3. An order can be placed and read back.
4. Each setting can be removed on its own: its field disappears, nothing else
   changes, and Kubernetes still accepts the YAML.
5. The app works without its optional environment values. This runs in a
   temporary namespace that is deleted afterwards.
6. No secrets are in tracked files, or in new files that are not ignored.

Checks 3 and 5 place real test orders in the sample database.

`pnpm run site:test` tests the API and the website. It needs the results database and
Google Chrome.

## Remove everything

```
pnpm run teardown
```

It asks you to type `configjury`, then deletes only that cluster. Docker images
stay on your computer. So does the runner's results database. To delete it too, with
all stored results: `docker rm -f configjury-results-db`, then
`docker volume rm configjury-results-data`, and delete `runner/.env`. The raw files
stay in `runner/results/`.

## Good to know

- **Orders are temporary.** Replacing the database pod erases them. The app then
  recreates its tables and sample products by itself.
- **The database password** is random and is created by the first deploy. It is
  stored only in a Kubernetes Secret inside the cluster.
- **Test copies have no internet.** They cannot charge a card or send an email ([how it works](projects/README.md#the-internet-block)).
- **Your other clusters are safe.** Every kubectl and Helm command that touches a
  cluster names `kind-configjury`, and setup puts your default kubectl cluster back.
- **Setup fails with "could not find a log line"?** Several kind clusters
  together can use up a system limit on file watchers (inotify). Raise it, then
  run setup again:

  ```
  sudo sysctl fs.inotify.max_user_instances=512 fs.inotify.max_user_watches=524288
  ```

  This lasts until a reboot. To keep it, put both settings in a file in `/etc/sysctl.d/`.

## Rule for failure tests: prove the data survived

Every failure test must:

1. Place an order **before** causing the failure, and save its ID.
2. Cause the failure and wait for the app to recover.
3. Read **the same order** back, and check that its contents are unchanged.

"The app is ready again" is not enough. After losing its database, the app
recreates empty tables and looks healthy although every order is gone. Order IDs
also start again from 1, so compare the whole order and not only its ID.
The [sample app README](sample-app/README.md#when-lost-tables-are-recreated)
lists the log messages that show data loss.
