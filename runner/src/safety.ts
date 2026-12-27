// Refuses charts that could reach beyond their own temporary namespace.
const ALLOWED = ["Deployment", "StatefulSet", "Job", "CronJob", "Pod", "Service", "ConfigMap", "Secret", "ServiceAccount", "PersistentVolumeClaim",
  "PodDisruptionBudget", "Role", "RoleBinding", "Ingress"];
const CLUSTER_WIDE = ["ClusterRole", "ClusterRoleBinding", "CustomResourceDefinition", "Namespace", "Node", "PersistentVolume", "StorageClass", "PriorityClass", "IngressClass",
  "APIService", "MutatingWebhookConfiguration", "ValidatingWebhookConfiguration", "ValidatingAdmissionPolicy", "ValidatingAdmissionPolicyBinding", "RuntimeClass", "CSIDriver"];
// What Kubernetes' own "baseline" level allows to add.
const CAPABILITIES = ["AUDIT_WRITE", "CHOWN", "DAC_OVERRIDE", "FOWNER", "FSETID", "KILL", "MKNOD", "NET_BIND_SERVICE", "SETFCAP", "SETGID", "SETPCAP", "SETUID", "SYS_CHROOT"];

const podSpecOf = (o: any): any => ({ Pod: o.spec, CronJob: o.spec?.jobTemplate?.spec?.template?.spec })[o.kind as string] ?? o.spec?.template?.spec;

/** Everything in these objects that ConfigJury does not allow, each with the reason. */
export function refusals(objects: any[], namespace: string): string[] {
  const found: string[] = [];
  for (const o of objects) {
    const name = `${o.kind}/${o.metadata?.name}`;
    const no = (what: string, why: string) => void found.push(`${name} ${what}. ${why}`);
    if (CLUSTER_WIDE.includes(o.kind)) {
      no("belongs to the whole cluster", "It would stay behind after the test, or change other apps");
      continue;
    }
    if (o.kind === "NetworkPolicy") {
      no("changes who may talk to whom", "It could open ConfigJury's block of the internet. Switch it off in the values file");
      continue;
    }
    if (o.kind === "HorizontalPodAutoscaler") {
      no("changes the number of copies by itself", "The test could not tell its work from the failure's. Switch it off in the values file");
      continue;
    }
    if (o.kind === "DaemonSet") {
      no("runs on every machine of the cluster", "It is made for the cluster itself, not for one app");
      continue;
    }
    if (!ALLOWED.includes(o.kind)) {
      no("is of a kind that ConfigJury does not know", "It may need extra software in the cluster. Switch it off in the values file");
      continue;
    }
    if (o.metadata?.namespace !== undefined && o.metadata.namespace !== namespace) no(`belongs to the namespace "${o.metadata.namespace}"`, "A test may only touch its own temporary namespace");
    if (o.kind === "RoleBinding" && o.roleRef?.kind !== "Role") no("uses a role of the whole cluster", "A test copy must not get rights from outside its own namespace");
    if (o.kind === "RoleBinding" && (o.subjects ?? []).some((s: any) => s.namespace !== undefined && s.namespace !== namespace)) no("gives rights to another namespace", "A test may only touch its own temporary namespace");
    if (o.kind === "Service" && (o.spec?.externalIPs ?? []).length > 0) no("takes over addresses outside the cluster (externalIPs)", "It could catch the traffic of others");
    if (o.kind === "PersistentVolumeClaim" && o.spec?.volumeName) no("asks for a certain existing disk", "It could hold real data");
    const pod = podSpecOf(o);
    if (!pod) continue;
    for (const key of ["hostNetwork", "hostPID", "hostIPC"]) if (pod[key]) no(`uses ${key}`, "It would leave its container and see the host");
    for (const v of pod.volumes ?? []) if (v.hostPath) no(`uses files of the host (${v.hostPath.path})`, "It could read or change files that do not belong to the test");
    for (const c of [...(pod.initContainers ?? []), ...(pod.containers ?? []), ...(pod.ephemeralContainers ?? [])]) {
      if (c.securityContext?.privileged) no(`has a privileged container (${c.name})`, "It could do anything on the host");
      const added = (c.securityContext?.capabilities?.add ?? []).filter((x: string) => !CAPABILITIES.includes(x));
      if (added.length > 0) no(`gives the container ${c.name} extra powers (${added.join(", ")})`, "It could leave its container");
      if ((c.ports ?? []).some((p: any) => p.hostPort)) no(`opens a port on the host (${c.name})`, "It would be reachable from outside the test");
    }
  }
  return found;
}
