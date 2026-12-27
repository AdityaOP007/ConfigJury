// Keeps test copies away from the internet, so that a test cannot charge a card or send an email.
import { CLUSTER, kubectl, run } from "../../scripts/lib.mjs";

/** A rule of Kubernetes: copies may talk only to their own namespace and to the cluster's name service. */
export const NO_INTERNET = {
  apiVersion: "networking.k8s.io/v1", kind: "NetworkPolicy", metadata: { name: "configjury-no-internet" },
  spec: {
    podSelector: {}, policyTypes: ["Egress"],
    egress: [
      { to: [{ podSelector: {} }] },
      { to: [{ namespaceSelector: { matchLabels: { "kubernetes.io/metadata.name": "kube-system" } }, podSelector: { matchLabels: { "k8s-app": "kube-dns" } } }],
        ports: [{ protocol: "UDP", port: 53 }, { protocol: "TCP", port: 53 }] },
    ],
  },
};
export const blockInternet = (namespace: string) => kubectl(["create", "-n", namespace, "-f", "-"], { input: JSON.stringify(NO_INTERNET) });

/**
 * Kubernetes needs about a second to use its rule for a new copy, and in that second the copy would
 * reach the internet. So the firewall of the cluster's node also blocks it, before any copy starts.
 * It concerns only pods of ConfigJury's own cluster, and only while a runner works.
 */
const CHAIN = "CONFIGJURY-NO-INTERNET";
const node = (script: string) => run("docker", ["exec", `${CLUSTER}-control-plane`, "sh", "-ec", script]);
const REMOVE = `for t in iptables ip6tables; do
  while $t -w -C FORWARD -j ${CHAIN} 2>/dev/null; do $t -w -D FORWARD -j ${CHAIN}; done
  if $t -w -S ${CHAIN} >/dev/null 2>&1; then $t -w -F ${CHAIN}; $t -w -X ${CHAIN}; fi
done`;

export async function closeFirewall(): Promise<void> {
  const pods = (await kubectl(["get", "nodes", "-o", "jsonpath={.items[0].spec.podCIDR}"])).trim();
  if (!/^\d+\.\d+\.\d+\.\d+\/\d+$/.test(pods)) throw new Error(`the cluster's address range for pods is not known: "${pods}"`);
  // IPv6 is not used inside this cluster, so nothing may pass there.
  await node(`${REMOVE}
    iptables -w -N ${CHAIN}; iptables -w -A ${CHAIN} -s ${pods} ! -d ${pods} -j REJECT; iptables -w -I FORWARD 1 -j ${CHAIN}
    ip6tables -w -N ${CHAIN}; ip6tables -w -A ${CHAIN} -j REJECT; ip6tables -w -I FORWARD 1 -j ${CHAIN}`);
}
export const openFirewall = () => node(REMOVE);
export const firewallIsClosed = async () => (await node("iptables -w -S FORWARD")).includes(CHAIN);
