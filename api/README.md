# API

Reads saved results from the results database. It cannot change them and cannot start tests.

`pnpm run site` starts it together with the website, on `127.0.0.1:4170` only.

| Address | Answer |
| --- | --- |
| `/api/settings` | the settings file and the verdict of each tested line |
| `/api/settings/<name>` | everything behind one verdict: batches, rounds, proof, recovery |
| `/api/batches` | all batches: date, seed, rules version, checksums, counts |
| `/api/runs/<batch>/<run>` | one single run, such as `20261226T105414/51-freeze-normal` |

Errors are short: `{"error": "database_off", "message": "The results database is off."}`.
Details appear only in the terminal.

## Its own database user

The first `pnpm run site` creates `configjury_reader`, which may only read the four result
tables. Its random password is in `api/.env`, which Git ignores. To remove the user again:

```
docker exec configjury-results-db psql -U configjury -d configjury \
  -c "DROP OWNED BY configjury_reader" -c "DROP ROLE configjury_reader"
rm api/.env
```

## Facts that are not in the database

`notes.json` holds the explanations and a few facts that no table has: the limits 10 and 40,
the slipped round, and why the memory and CPU limits are UNPROVEN. Each fact names its source,
and the tests compare it with that file.

## Decisions in simple words

- **Why a separate user?** A bug in the website must not be able to damage hours of test results.
  The code only reads, and the database refuses everything else. Two locks, not one.
- **Why never calculate a verdict here?** Two places that calculate can disagree. The runner
  decides once and saves it. The API only reads that.
- **What if batches disagree?** The API says "BATCHES DISAGREE" and picks none.
- **Why check names if the SQL is already safe?** Parameters stop SQL injection. The check
  also keeps nonsense away from the database, and gives a clear answer.
- **Why is the `Host` header checked?** Another website could point its own name at your
  computer and read the API through your browser. Only `127.0.0.1` and `localhost` are answered.
- **Why name every column of a run?** Sending everything is easy, but then a new internal
  field would be public by accident.
