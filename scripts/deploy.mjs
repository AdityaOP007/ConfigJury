import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parse } from "yaml";
import { CHART, CLUSTER, IMAGE, NAMESPACE, ensurePassword, installApp, kubectl, main, requireCluster, run } from "./lib.mjs";

const succeeds = (command, args) => run(command, args).then(() => true, () => false);

async function ensureInDocker(image) {
  if (await succeeds("docker", ["image", "inspect", image])) {
    console.log(`Already in Docker: ${image}`);
    return;
  }
  console.log(`Downloading ${image}`);
  try {
    await run("docker", ["pull", image], { show: true });
  } catch {
    throw new Error(
      `Could not download the PostgreSQL image "${image}". Docker's reason is shown above.\n` +
        "Nothing was deployed. Check your internet connection and the image name in sample-app/chart/values.yaml, then run deploy again.",
    );
  }
}

/** Copies an image from Docker into the cluster, unless the cluster already has it. */
async function loadImage(image) {
  if (await succeeds("docker", ["exec", `${CLUSTER}-control-plane`, "crictl", "inspecti", "-q", image])) {
    console.log(`Already in the cluster: ${image}`);
    return;
  }
  // Public images list many CPU types, but Docker keeps only yours, and
  // "kind load docker-image" fails on the missing ones. So export just yours.
  const platform = (await run("docker", ["image", "inspect", image, "--format", "{{.Os}}/{{.Architecture}}"])).trim();
  const folder = await mkdtemp(path.join(tmpdir(), "configjury-"));
  try {
    const archive = path.join(folder, "image.tar");
    await run("docker", ["save", "--platform", platform, "-o", archive, image]);
    await run("kind", ["load", "image-archive", archive, "--name", CLUSTER], { show: true });
    console.log(`Loaded: ${image}`);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

await main(async () => {
  await requireCluster();

  // First, because it is the step most likely to fail. Docker keeps the image,
  // so later deploys and new clusters do not download it again.
  const postgres = parse(await readFile(path.join(CHART, "values.yaml"), "utf8")).database.image;
  await ensureInDocker(postgres);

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
