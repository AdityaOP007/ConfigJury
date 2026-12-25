import { CLUSTER, clusterExists, kubectl, main, run } from "./lib.mjs";

const TOOLS = [
  ["docker", ["version", "--format", "{{.Server.Version}}"], "see https://docs.docker.com/engine/install/fedora/"],
  ["kubectl", ["version", "--client"], "see https://kubernetes.io/docs/tasks/tools/install-kubectl-linux/"],
  ["kind", ["version"], "see https://kind.sigs.k8s.io/docs/user/quick-start/#installation"],
  ["helm", ["version", "--short"], "sudo dnf install helm"],
  ["k6", ["version"], "sudo dnf install https://dl.k6.io/rpm/repo.rpm && sudo dnf install k6"],
];

await main(async () => {
  const results = await Promise.all(
    TOOLS.map(async ([tool, args, install]) => {
      try {
        const version = (await run(tool, args)).trim().split("\n")[0];
        console.log(`found    ${tool}: ${version}`);
        return true;
      } catch (error) {
        const hint = error.message.includes("not installed")
          ? `To install: ${install}`
          : "It is installed but did not answer. For Docker, check that it is running.";
        console.log(`${tool === "k6" ? "missing (not needed until load tests)" : "PROBLEM "} ${tool}. ${hint}`);
        return tool === "k6";
      }
    }),
  );
  if (results.includes(false)) throw new Error("Fix the problems above, then run setup again.");

  if (await clusterExists()) {
    console.log(`Cluster "${CLUSTER}" already exists.`);
  } else {
    // kind makes the new cluster the default for kubectl. Put the old default
    // back, so commands meant for another cluster still go there.
    const previous = await run("kubectl", ["config", "current-context"]).then((s) => s.trim(), () => "");
    try {
      await run("kind", ["create", "cluster", "--name", CLUSTER, "--wait", "2m"], { show: true });
    } catch (error) {
      if (process.platform !== "linux") throw error;
      throw new Error(
        `${error.message}\nOn Linux with several kind clusters, the usual cause is a low inotify limit. To raise it:\n` +
          "  sudo sysctl fs.inotify.max_user_instances=512 fs.inotify.max_user_watches=524288",
      );
    } finally {
      if (previous) await run("kubectl", ["config", "use-context", previous]);
    }
  }
  try {
    await kubectl(["wait", "--for=condition=Ready", "node", "--all", "--timeout=60s"], { show: true });
  } catch {
    throw new Error(`Cluster "${CLUSTER}" exists but is not answering. Try: docker start ${CLUSTER}-control-plane`);
  }
  console.log("Setup finished. Next: pnpm run deploy");
});
