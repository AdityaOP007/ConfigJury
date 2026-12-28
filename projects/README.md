# Test your own app

Each folder here is one app. Its file `configjury.yaml` is all that ConfigJury knows about it. A new app
needs no change to ConfigJury's code.

> **Only test projects that you trust, and only with test data.** ConfigJury builds and runs the app's
> code on your computer. Its copies cannot reach the internet and the obvious dangers are refused, but
> this is no protection against code that wants to do harm. Never use real passwords or customer data.

**Linux only.** ConfigJury freezes and kills processes from the cluster's node and reads counters
of the Linux kernel. Nothing was tested on Windows or macOS.

## What an app needs

- a Helm chart (a folder, or a fixed version from the internet) with one Deployment for the app
- **2 or more copies.** With one copy, every failure is an outage, and there is nothing to compare
- an HTTP address that says whether the app is ready
- an image: a folder with a Dockerfile, or a fixed version with its checksum
- a readiness or liveness probe, if you want to test a freeze

## Five steps

First set up ConfigJury itself: `pnpm install`, then `pnpm run setup` (see the [main README](../README.md)).

**1. Let ConfigJury suggest a file.** It reads the chart and tries out which values remove which line.

```
pnpm run app init my-app --chart ../my-app/chart --values ../my-app/values.yaml
pnpm run app init my-app --chart oci://example.com/charts/my-app --version 1.2.3
```

**2. Finish `projects/my-app/configjury.yaml`.** The lines marked TODO need somebody who knows the app:
the image, and what visitors ask for. Set 2 or more copies in the values file.

**3. Give it test values, if it needs any.** The file only names variables. Put invented values into
`projects/my-app/.env`, which Git ignores, or into the environment.

**4. Check it.** This takes a few minutes and must pass before any test:

```
pnpm run app check my-app
```

It proves that the chart asks for nothing dangerous, that the internet block works, that the app installs
normally and without each line, and that 90 seconds of normal traffic get no wrong answer. After a change
of the files, check again.

**5. Test a line.** On the website (`pnpm run site`, then choose the project), or here:

```
pnpm run experiment judge --project my-app --setting replicas --failure crash --rounds 1   # quick look, no verdict
pnpm run experiment judge --project my-app --setting replicas --failure crash              # 30 runs, 1 to 1.5 hours, verdict
```

## The file

[A complete example](forgeflow-items/configjury.yaml) with a database, and
[a small one](podinfo/configjury.yaml) with a chart from the internet.

| Part | Meaning |
| --- | --- |
| `name`, `title` | the name of the folder, and the name on the website |
| `chart` | `path`, or `oci` with `version` and `sha256`. `values`: one file or a list |
| `image` | `build` (a folder) and `name`, or `pull: "name:version@sha256:..."` |
| `app` | `deployment`, `service`, `port` (of the container) and `ready` (its address). `container` if the pod has several |
| `secrets` | Kubernetes Secrets to create: `{ env: NAME }` for a test value, `random` for a new one in each run |
| `visitors` | requests, each with a `share` and the right answer in `expect` |
| `marker` | optional: `save` something before the failure, and `read` it afterwards. `{marker}` stands for its `id` |
| `settings` | the lines to test, and in which `failures`: `gentle`, `crash`, `freeze` |

- **A setting** is a `value` of the chart (it is set to `null`), or a `line` of the final YAML, for charts that
  have it built in: `replicas`, `readinessProbe`, `livenessProbe`, `resources.limits.cpu`,
  `resources.limits.memory` or `env.NAME`. ConfigJury proves that nothing else changes.
- **`expect`** needs a `status`. It can also have `contains` (a text), `json` (fields and their values),
  `has` (fields that must exist) and `header`.
- **Which failure suits which line?** `replicas`: crash or gentle. Probes: freeze. For an environment value also say
  when it is used: `testedWhen: { correct: [home] }` or `{ sent: [order] }`. CPU and memory limits
  can be listed, but the load is too light to say much about them.

## What is refused, and why

| Refused | Because |
| --- | --- |
| objects of the whole cluster, such as ClusterRole or CustomResourceDefinition | they would stay behind, or change other apps |
| host files, the host's network or processes, open ports on the host | the app would leave its container |
| privileged containers and extra powers | they could do anything on the host |
| NetworkPolicy | it could open the block of the internet |
| HorizontalPodAutoscaler | its work could not be told apart from the failure's |
| other namespaces | a test may only touch its own temporary one |

Often one value switches such a part off, for example `serviceMonitor.enabled: false`.

## The internet block

Test copies cannot reach the internet, so they cannot charge a card or send an email. Two locks do this:
a NetworkPolicy in each temporary namespace, and a rule in the firewall of the cluster's node. The first one alone
was not enough: in a real trial, a new copy could reach the internet for about a second before the rule worked.
Each check tries both without and with the locks, and each run tries again. A run with
internet does not count. The firewall rule covers the whole ConfigJury cluster, and is removed after the test.

## If it does not work

- **"needs test values for ..."**: step 3.
- **A copy does not become ready:** the check prints the pods and their last warnings.
- **Normal traffic gets wrong answers:** the first reasons are printed. Often `expect` is too strict, or an
  answer contains something that changes.
- **The app needs a service on the internet:** ConfigJury cannot test it. Use a pretend service inside the chart.
- **UNPROVEN, "too unsteady" or "too busy":** two identical copies differed too much, or the laptop was busy in more than
  three rounds. Close other programs before you start a test. If it stays, this app cannot be judged with this load, and that
  is an honest answer. Repeating a test until it says what you hoped for is not.
