// Which bucket a client address belongs to. An IPv6 customer gets a whole /64 network (2^64 addresses)
// from the provider, so counting single addresses would limit nobody: those count together.
import { isIPv6 } from "node:net";

export function clientKey(ip: string | undefined): string {
  if (ip === undefined) return "unknown";
  const address = ip.split("%")[0] as string; // without a zone (`fe80::1%eth0`)
  if (!isIPv6(address)) return ip;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
  if (mapped !== undefined) return mapped;
  const [head = "", tail] = address.split("::");
  const groups = head === "" ? [] : head.split(":");
  if (tail !== undefined) {
    // An IPv4 ending (`::1.2.3.4`) stands for two groups.
    const after = tail === "" ? 0 : tail.split(":").length + (tail.includes(".") ? 1 : 0);
    while (groups.length + after < 8) groups.push("0");
    if (tail !== "") groups.push(...tail.split(":"));
  }
  const network = groups.slice(0, 4).map((group) => Number.parseInt(group, 16).toString(16));
  return `${network.join(":")}::/64`;
}
