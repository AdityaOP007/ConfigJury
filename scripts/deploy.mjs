import { readFile } from "node:fs/promises";
import path from "node:path";
import { parse } from "yaml";
import {
  CHART, IMAGE, NAMESPACE, ensureInDocker, ensurePassword, installApp, kubectl, loadImage, main, requireCluster, run,
} from "./lib.mjs";

await main(async () => {
  await requireCluster();

  // First, because it is the step most likely to fail. Docker keeps the image,
  // so later deploys and new clusters do not download it again.
  const postgres = parse(await readFile(path.join(CHART, "values.yaml"), "utf8")).database.image;
  await ensureInDocker(postgres, "PostgreSQL", "sample-app/chart/values.yaml");

  console.log("1/4 Building the image");
  await run("docker", ["build", "--provenance=false", "-f", "sample-app/Dockerfile", "-t", `${IMAGE}:latest`, "."], { show: true });
  // Name the image after its content. Changed code gets a new tag, so Kubernetes
  // starts new pods; unchanged code keeps its tag and nothing restarts.
  const id = (await run("docker", ["image", "inspect", `${IMAGE}:latest`, "--format", "{{.Id}}"])).trim();
  const tag = id.replace("sha256:", "").slice(0, 12);
  await run("docker", ["tag", `${IMAGE}:latest`, `${IMAGE}:${tag}`]);

  console.log("2/4 Loading the app and PostgreSQL images into the cluster");
  await loadImage(`${IMAGE}:${tag}`);
  await loadImage(postgres);

  console.log("3/4 Preparing the namespace and database password");
  const namespace = { apiVersion: "v1", kind: "Namespace", metadata: { name: NAMESPACE } };
  await kubectl(["apply", "-f", "-"], { input: JSON.stringify(namespace) });
  console.log((await ensurePassword(NAMESPACE)) ? "Created a new password" : "Kept the existing password");

  console.log("4/4 Installing the chart and waiting until everything is ready");
  try {
    await installApp({ namespace: NAMESPACE, tag, show: true });
  } catch (error) {
    await kubectl(["get", "pods", "-n", NAMESPACE], { show: true });
    throw error;
  }
  await kubectl(["get", "pods", "-n", NAMESPACE], { show: true });
  console.log("Deploy finished. Next: pnpm run open");
});
