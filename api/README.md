# API and worker

The API reads saved results, which it cannot change, and puts tests into a queue. The worker is a
separate process that takes one test at a time from the queue and starts the [runner](../runner/README.md).

`pnpm run site` starts both together with the website, on `127.0.0.1:4170` only. It also starts
the results database if it is off, for example after a restart of the laptop.

| Address | Answer |
| --- | --- |
| `/api/settings` | the settings file and the verdict of each tested line |
| `/api/settings/<name>` | everything behind one verdict: batches, rounds, proof, recovery |
| `/api/batches` | all batches: date, seed, rules version, checksums, counts |
| `/api/runs/<batch>/<run>` | one single run, such as `20261226T105414/51-freeze-normal` |
| `/api/tests` | what can be started, the queue and the history |
| `/api/tests/<id>` | one test: the current step, time left, rounds so far, result |
| `/api/projects`, `/api/projects/<project>` | all apps, and one app with its lines and tests |
| `/api/projects/<project>/results/<batch>` | one full test. `/runs/<batch>/<run>` gives one run of it |
| `POST /api/tests` | start a test: `requestId`, `project`, `kind` (`quick` or `full`), `setting`, `failure` |
| `POST /api/tests/<id>/cancel` | cancel a test |

Errors are short: `{"error": "database_off", "message": "The results database is off."}`.
Details appear only in the terminal.

## The queue and the worker

The queue is one table, `queue.tests`. Everything the worker knows is in it, so any worker can carry on.

- **One at a time.** PostgreSQL allows one worker (a lock that ends with its owner) and one
  running test (a unique index). The runner has its own lock, which also covers a runner
  started by hand. The queue waits for that one.
- **Before each test** the worker checks the cluster, the project's own check, the inotify limit, 5 GB of free
  disk space and other runners. If something is wrong, the test waits, and the page says what to do.
  On battery there is only a warning. The runner keeps the laptop awake.
- **The worker dies:** the runner notices that its standard input has closed, deletes its namespace and
  stops. The next worker resumes the same batch. Finished runs are kept, the interrupted one is repeated.
- **Everything dies:** the next worker first removes what was left behind, then resumes.
- **The code changed meanwhile:** the test is marked "interrupted" and not continued, because old
  and new runs would not be comparable.
- **Cancel:** the runner gets its normal stop signal and deletes the namespace. The database in it goes
  too, and with it any lock. "Cancelled" appears only after the worker has checked that nothing is left.
- **"Finished"** appears only when every run, and for a full test the verdict, is in the database.

The runner's words for each test are in `api/logs/test-<id>.log`.

**Who did what, and when?** `api/logs/actions.log` has one line for each start and cancel, also for refused ones:
the time, the project, the test and the result. It never holds anything else that a request contained.

## New results stay apart

Tests from the website have batch names that start with `web-`, and those from the terminal `hand-`. The original verdicts are read
without them. A new full test covers one failure, so it is compared with the original verdict for that
failure. If they differ, both are shown, also on the main page.

Every other project has tables of its own (a PostgreSQL schema), so its results can never mix with the shop's.

## Two database users

The first `pnpm run site` creates both. `configjury_reader` may only read the four result tables.
`configjury_queue` may only read, add and change rows of the queue. It cannot see the results or delete
anything. The random passwords are in `api/.env`, which Git ignores. To remove both users and the queue:

```
docker exec configjury-results-db psql -U configjury -d configjury \
  -c "DROP SCHEMA queue CASCADE" -c "DROP OWNED BY configjury_reader, configjury_queue" \
  -c "DROP ROLE configjury_reader, configjury_queue"
rm api/.env
```

## Facts that are not in the database

`notes.json` holds the explanations and a few facts that no table has: the limits 10 and 40 of the
first two versions,
the slipped round, and why the memory and CPU limits are UNPROVEN. Each fact names its source,
and the tests compare it with that file.

## Decisions in simple words

- **Why separate users?** A bug in the website must not be able to damage hours of test results.
  The code that shows results only reads, and the database refuses everything else. The code that
  changes the queue cannot reach the results at all.
- **Why never calculate a verdict here?** Two places that calculate can disagree. The runner
  decides once and saves it. The API only reads that.
- **What if batches disagree?** The API says "BATCHES DISAGREE" and picks none.
- **Why check names if the SQL is already safe?** Parameters stop SQL injection. The check
  also keeps nonsense away from the database, and gives a clear answer.
- **Why is the `Host` header checked?** Another website could point its own name at your
  computer and read the API through your browser. Only `127.0.0.1` and `localhost` are answered.
- **Why can another website not start a test?** Your browser can send requests to your own computer for
  any page you visit. So a start needs three things: the right `Host`, an `Origin` that is this very
  website, and a header that other websites may only send with our permission, which we never give.
- **Why a queue in the database and not in memory?** Memory is gone after a restart. The database
  also decides who comes first when two starts arrive in the same instant.
- **Why does each start carry a number?** A double click, or a second try after a lost answer, sends the
  same number. The database accepts it once.
- **Why is the runner not started through a shell?** A shell gives special characters a meaning. Without
  one, a name is only a name. And only names from a fixed list are accepted.
- **Why does the page ask every second, instead of keeping a connection open?** It is simple, and a
  refresh or a lost connection needs no special repair: the next question brings everything.
- **Why name every column of a run?** Sending everything is easy, but then a new internal
  field would be public by accident.

## Tests

`pnpm run site:test` runs all of them. The queue tests use the real API, the real worker and a throwaway
PostgreSQL container, but a pretend runner whose numbers are made up. They never write into the results
database. They cover the order, starts at the same time, cancel at each step, killed workers, a power
cut, the database or cluster being off, and requests from other websites.
