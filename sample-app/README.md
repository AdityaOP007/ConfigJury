# Sample app

A small shop built with Node.js, TypeScript, Express and PostgreSQL. ConfigJury
uses it as a test subject.

## Pages and endpoints

- `/`: lists the products
- `/order`: places an order and shows its ID
- `GET /api/products`
- `POST /api/orders` with `{"customerName": "Ada", "productId": 1, "quantity": 2}`
- `GET /api/orders/:id`
- `GET /healthz`: the process is alive. It does not use the database.
- `GET /readyz`: 200 only when the database can be reached

## Settings that can be removed

Set the value to `null` and the field disappears from the final YAML.

| Value in `chart/values.yaml` | Normal | What happens without it |
| --- | --- | --- |
| `app.memoryLimit` | `256Mi` | The app may use as much memory as the node has |
| `app.cpuLimit` | `500m` | The app may use any spare CPU |
| `app.livenessProbe` | `/healthz` | A stuck copy is not restarted |
| `app.readinessProbe` | `/readyz` | A copy gets traffic as soon as it starts |
| `app.replicas` | `3` | Kubernetes itself uses 1 |
| `app.dbPoolSize` | `10` | The app uses its own default, 10 |
| `app.requestTimeoutMs` | `5000` | The app uses its own default, 5000 |
| `app.controlOrdersEnabled` | `true` | New orders return 503 |
| `app.controlUnused` | `true` | Nothing: the app never reads it |

The last two are controls. Their effect is known, so ConfigJury can check that its own
verdicts are right.

For example: `helm template demo sample-app/chart --set app.image.tag=x --set app.cpuLimit=null`

`DB_POOL_SIZE` and `REQUEST_TIMEOUT_MS` currently equal the app's defaults, so removing them
should change nothing. That makes them settings a future ConfigJury should call
"not needed".

## Environment values

Optional. The defaults are in `src/config.ts`:

- `DB_POOL_SIZE` (10): how many database connections one copy may use for requests.
  Extra requests wait for a free one. Each copy also keeps one separate connection
  for readiness and table setup.
- `REQUEST_TIMEOUT_MS` (5000): how long a request may spend on the database,
  including waiting for a connection. After that the query is cancelled and the
  user gets a 503.

- `CONTROL_ORDERS_ENABLED` (off): `true` allows new orders. Without it, the order API and
  the order form return 503. Everything else keeps working.

An invalid value, such as `DB_POOL_SIZE=abc`, stops the app with a clear message.

Required: `DB_HOST`, `DB_NAME`, `DB_USER` and `DB_PASSWORD`. The chart sets these.

## When lost tables are recreated

The database uses temporary storage, so replacing its pod erases everything.

- **While the app is running:** the next request or readiness check finds the
  tables missing. The app logs `WARNING: DATA LOSS`, recreates the tables and
  sample products, and tries again. Earlier orders are gone, and order IDs start
  again from 1. At least one copy logs the warning, but not always every copy.
- **When a copy starts:** it creates the tables if they are missing and logs
  `Created new, empty database tables`. This is normal on a first install. A new
  copy cannot know whether there was data before, so at any other time this line
  also means data was lost.

A test that looks for data loss must search for both messages, in the logs of
every copy.

## Design decisions

- **Limits and requests are separate values.** A request is what Kubernetes
  reserves; a limit is the most the app may use. If a request is missing,
  Kubernetes copies the limit into it. Removing a limit would then change two
  things, and the experiment would not be fair.
- **Liveness ignores the database.** Restarting the app cannot repair a broken
  database, so a database problem should not cause restarts. Readiness does check
  it, so that copy stops getting traffic until the database is back.
- **An advisory lock protects table creation.** Three copies start together. The
  first to take the lock creates the tables, and the others wait, then find the
  work already done.
- **PostgreSQL cancels slow queries itself.** If the app only stopped waiting, an
  order could still be saved after the user was told it failed.
- **On SIGTERM the app keeps serving for 2 seconds**, because Kubernetes needs a
  moment to stop sending it traffic. Then it finishes open requests and exits.
- **The image tag comes from the image's content.** New code gets a new tag, so
  Kubernetes always notices the change.
