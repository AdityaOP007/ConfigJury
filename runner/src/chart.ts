// Proves that removing a setting changes only that setting.
import { assertOnlyRemoved, differences, flattenYaml } from "../../scripts/chart.mjs";
import { CHART, RELEASE, helm } from "../../scripts/lib.mjs";
import type { Setting } from "./config.ts";

/** Helm arguments that remove a setting. Used for both the proof and the real install. */
export function removalArgs(setting: Setting | null): string[] {
  return setting ? ["--set", `${setting.path}=null`] : [];
}

async function render(imageTag: string, setting: Setting | null): Promise<Map<string, unknown>> {
  return flattenYaml(
    await helm(["template", RELEASE, CHART, "--set-string", `app.image.tag=${imageTag}`, ...removalArgs(setting)]),
  );
}

/** Checks every setting before anything is installed. Returns the normal fields. */
export async function proveRemovals(imageTag: string, settings: Setting[]): Promise<Map<string, unknown>> {
  const [normal, ...variants] = await Promise.all([render(imageTag, null), ...settings.map((s) => render(imageTag, s))]);
  settings.forEach((setting, i) => assertOnlyRemoved(setting.name, setting.target, normal!, variants[i]!));
  return normal!;
}

/** The same check for what was really installed. */
export function proveInstalled(manifest: string, normal: Map<string, unknown>, setting: Setting | null): void {
  const installed = flattenYaml(manifest);
  if (setting) {
    assertOnlyRemoved(setting.name, setting.target, normal, installed);
    return;
  }
  const { removed, added, changed } = differences(normal, installed);
  const all = [...removed, ...added, ...changed];
  if (all.length > 0) throw new Error(`the installed normal copy differs from the chart: ${all.join(", ")}`);
}
