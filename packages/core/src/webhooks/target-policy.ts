// Where a webhook may be sent (webhooks.md §6, SSRF protection). A webhook URL comes from a
// customer, so without these checks it could make our servers call internal services or the
// cloud metadata endpoint. The rules:
//
// - `https:` only (`http:` only when the policy allows it, for local development);
// - no credentials in the URL; only allowed ports (443 and 8443 by default);
// - hostnames: no single-label names (resolved through search domains) and no internal-only
//   names (`localhost`, `.local`, `.internal`, `.home.arpa`);
// - every address the name resolves to must be a public unicast address, otherwise the URL is
//   refused (a mix of public and private answers is a DNS rebinding trick). The caller then
//   connects to the checked address only (`safe-fetch` in the worker pins it).
//
// IP literals in any spelling (`2130706433`, `0177.0.0.1`, `0x7f.1`, `[::ffff:127.0.0.1]`) are
// normalised by the WHATWG URL parser before these checks, so they are caught as what they are.
import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { err, ok, type Result } from "../result.js";

/** IPv4 ranges that are not public unicast (IANA special-purpose registry, RFC 6890 and later). */
const BLOCKED_IPV4: readonly [string, number][] = [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // carrier-grade NAT (also Alibaba Cloud metadata, 100.100.100.200)
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local (cloud metadata, 169.254.169.254)
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // documentation
  ["192.88.99.0", 24], // 6to4 relay anycast
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, and 255.255.255.255 broadcast
];

/**
 * IPv6: only global unicast (`2000::/3`) is allowed, minus the ranges inside it that are not
 * public or that embed an IPv4 address (6to4, Teredo, NAT64 would let `127.0.0.1` through).
 * Everything outside `2000::/3` is refused: loopback, unspecified, IPv4-mapped and -compatible,
 * NAT64 `64:ff9b::/96`, unique-local `fc00::/7` (AWS metadata `fd00:ec2::254`), link-local,
 * site-local and multicast.
 */
const GLOBAL_IPV6 = new BlockList();
GLOBAL_IPV6.addSubnet("2000::", 3, "ipv6");
const BLOCKED_IPV6: readonly [string, number][] = [
  ["2001::", 23], // IETF protocol assignments, including Teredo 2001::/32
  ["2001:db8::", 32], // documentation
  ["2002::", 16], // 6to4 (embeds an IPv4 address)
  ["3fff::", 20], // documentation (RFC 9637)
];

const BLOCKED = new BlockList();
for (const [network, prefix] of BLOCKED_IPV4) BLOCKED.addSubnet(network, prefix, "ipv4");
for (const [network, prefix] of BLOCKED_IPV6) BLOCKED.addSubnet(network, prefix, "ipv6");

/** True for a public unicast IPv4 or IPv6 address; false for anything else, including non-IPs. */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !BLOCKED.check(address, "ipv4");
  if (family === 6) return GLOBAL_IPV6.check(address, "ipv6") && !BLOCKED.check(address, "ipv6");
  return false;
}

export interface WebhookTargetPolicy {
  /** Allow `http:` URLs (local development only; never in production). */
  readonly allowHttp: boolean;
  /** Ports a URL may name; `"any"` only in the development policy. */
  readonly allowedPorts: readonly number[] | "any";
  /** Which resolved addresses may be connected to. Default: public unicast only. */
  readonly isAllowedAddress: (address: string) => boolean;
}

export const DEFAULT_WEBHOOK_TARGET_POLICY: WebhookTargetPolicy = Object.freeze({
  allowHttp: false,
  allowedPorts: Object.freeze([443, 8443]),
  isAllowedAddress: isPublicAddress,
});

/**
 * Local development only (`ALLOW_HTTP_WEBHOOKS=true`, testnet, never in production): `http:`, any
 * port, and any address, so a receiver on the developer's machine (`http://127.0.0.1:3001/…`)
 * works. Names such as `localhost` stay refused: use the IP address.
 */
export const DEVELOPMENT_WEBHOOK_TARGET_POLICY: WebhookTargetPolicy = Object.freeze({
  allowHttp: true,
  allowedPorts: "any",
  isAllowedAddress: (address: string) => isIP(address) !== 0,
});

export const MAX_WEBHOOK_URL_LENGTH = 2048;

export type WebhookTargetProblem =
  | "invalid_url"
  | "url_too_long"
  | "scheme_not_allowed"
  | "credentials_not_allowed"
  | "port_not_allowed"
  | "host_not_allowed"
  | "address_not_allowed"
  | "dns_failure"
  | "timeout";

export interface WebhookUrl {
  readonly url: URL;
  /** The hostname without IPv6 brackets or a trailing dot. */
  readonly host: string;
  readonly port: number;
  /** Set when the host is an IP literal: no DNS lookup is needed. */
  readonly literal: ResolvedAddress | undefined;
}

export interface ResolvedAddress {
  readonly address: string;
  readonly family: 4 | 6;
}

/** Resolves a hostname to every address it has. */
export type HostResolver = (hostname: string) => Promise<readonly ResolvedAddress[]>;

export const systemResolver: HostResolver = async (hostname) =>
  (await lookup(hostname, { all: true, verbatim: true })).map(({ address, family }) => ({
    address,
    family: family === 6 ? 6 : 4,
  }));

const INTERNAL_NAMES = /(^|\.)(localhost|local|internal|home\.arpa)$/;

/** Checks a webhook URL without any network access (scheme, credentials, port, host, IP literals). */
export function parseWebhookUrl(
  raw: string,
  policy: WebhookTargetPolicy = DEFAULT_WEBHOOK_TARGET_POLICY,
): Result<WebhookUrl, WebhookTargetProblem> {
  if (raw.length > MAX_WEBHOOK_URL_LENGTH) return err("url_too_long");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return err("invalid_url");
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && policy.allowHttp)) return err("scheme_not_allowed");
  if (url.username !== "" || url.password !== "") return err("credentials_not_allowed");
  const port = url.port === "" ? (url.protocol === "https:" ? 443 : 80) : Number(url.port);
  if (policy.allowedPorts !== "any" && !policy.allowedPorts.includes(port)) return err("port_not_allowed");

  const host = url.hostname.replace(/^\[(.*)\]$/, "$1").replace(/\.$/, "");
  if (host === "") return err("invalid_url");
  const family = isIP(host);
  if (family !== 0) {
    if (!policy.isAllowedAddress(host)) return err("address_not_allowed");
    return ok({ url, host, port, literal: { address: host, family: family === 6 ? 6 : 4 } });
  }
  if (!host.includes(".") || INTERNAL_NAMES.test(host)) return err("host_not_allowed");
  return ok({ url, host, port, literal: undefined });
}

/**
 * The address to connect to: the IP literal, or the first address the name resolves to when
 * every resolved address is allowed. Call it before every delivery attempt (answers change).
 */
export async function resolveWebhookTarget(
  target: WebhookUrl,
  options: { policy?: WebhookTargetPolicy; resolver?: HostResolver; signal?: AbortSignal } = {},
): Promise<Result<ResolvedAddress, WebhookTargetProblem>> {
  if (target.literal !== undefined) return ok(target.literal);
  const policy = options.policy ?? DEFAULT_WEBHOOK_TARGET_POLICY;
  let addresses: readonly ResolvedAddress[];
  try {
    addresses = await abortable((options.resolver ?? systemResolver)(target.host), options.signal);
  } catch (error) {
    return err(options.signal?.aborted === true || isAbortError(error) ? "timeout" : "dns_failure");
  }
  const [first] = addresses;
  if (first === undefined) return err("dns_failure");
  if (!addresses.every(({ address }) => isIP(address) !== 0 && policy.isAllowedAddress(address))) {
    return err("address_not_allowed");
  }
  return ok(first);
}

/** Checks a URL and resolves its target in one step (endpoint creation, each delivery attempt). */
export async function checkWebhookTarget(
  raw: string,
  options: { policy?: WebhookTargetPolicy; resolver?: HostResolver; signal?: AbortSignal } = {},
): Promise<Result<{ target: WebhookUrl; address: ResolvedAddress }, WebhookTargetProblem>> {
  const parsed = parseWebhookUrl(raw, options.policy);
  if (!parsed.ok) return parsed;
  const address = await resolveWebhookTarget(parsed.value, options);
  return address.ok ? ok({ target: parsed.value, address: address.value }) : address;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");
}

/** A DNS lookup cannot be cancelled; stop waiting for it when the signal fires. */
function abortable<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) return promise;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}
