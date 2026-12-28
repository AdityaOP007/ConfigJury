# Details for daily use

The short version is in the [main README](../README.md). This page has the rest.

## Set up the sample shop by hand

Tests make their own temporary copies, so they do not need this. It is for looking around in the shop.

```
pnpm run setup      # create the "configjury" cluster
pnpm run deploy     # build the image, load it, install the chart, wait
pnpm run open       # keep this running, then open http://localhost:18080
```

Type `run` each time: plain `pnpm setup` and `pnpm deploy` are different commands
built into pnpm. Setup and deploy can be run again at any time. Run deploy again
after changing the app or the chart.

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

## A second clone on the same computer

Give it names and ports of its own, so that it cannot touch the first one:

```
export CONFIGJURY_COPY=two CONFIGJURY_DB_PORT=55460 CONFIGJURY_OPEN_PORT=18090 SITE_PORT=4180
```

Its cluster is then `configjury-two`. Only one test runs at a time on the whole computer, also with two clones.

## Automatic checks on GitHub

[The workflow](../.github/workflows/checks.yml) runs on every push and pull request: types, unit tests, API tests, browser tests,
the demo build and a search for secrets in the whole history. It has read-only rights and no cluster, and it runs no experiment.
It uses the saved results in `api/test/saved`. After new tests, save them again:

```
node scripts/saved-results.mjs save
pnpm run export
```

## Good to know

- **Orders are temporary.** Replacing the database pod erases them. The app then
  recreates its tables and sample products by itself.
- **The database password** is random and is created by the first deploy. It is
  stored only in a Kubernetes Secret inside the cluster.
- **Test copies have no internet.** They cannot charge a card or send an email ([how it works](../projects/README.md#the-internet-block)).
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
The [sample app README](../sample-app/README.md#when-lost-tables-are-recreated)
lists the log messages that show data loss.
