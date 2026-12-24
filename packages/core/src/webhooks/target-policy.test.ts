// SSRF rules for webhook URLs (P6-T03, webhooks.md §6): addresses that are not public unicast in
// every spelling, URLs that must be refused before any network access, and names whose DNS
// answers point inside (including a mix of public and private answers).
import { describe, expect, it, vi } from "vitest";
import {
  checkWebhookTarget,
  DEFAULT_WEBHOOK_TARGET_POLICY,
  DEVELOPMENT_WEBHOOK_TARGET_POLICY,
  type HostResolver,
  isPublicAddress,
  parseWebhookUrl,
  type WebhookTargetProblem,
} from "./index.js";

const PUBLIC_V4 = "93.184.215.14";
const PUBLIC_V6 = "2606:2800:21f:cb07:6820:80da:af6b:8b2c";

const resolverOf =
  (answers: Record<string, string[]>): HostResolver =>
  async (hostname) => {
    const addresses = answers[hostname];
    if (addresses === undefined)
      throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: "ENOTFOUND" });
    return addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
  };

async function problem(
  url: string,
  resolver: HostResolver = resolverOf({}),
): Promise<WebhookTargetProblem | undefined> {
  const result = await checkWebhookTarget(url, { resolver });
  return result.ok ? undefined : result.error;
}

describe("isPublicAddress", () => {
  it.each([
    ["0.0.0.0", "this network"],
    ["10.1.2.3", "private"],
    ["100.100.100.200", "CGNAT (Alibaba metadata)"],
    ["127.0.0.1", "loopback"],
    ["127.255.255.254", "loopback"],
    ["169.254.169.254", "cloud metadata"],
    ["172.16.0.1", "private"],
    ["172.31.255.255", "private"],
    ["192.0.0.8", "IETF"],
    ["192.0.2.1", "documentation"],
    ["192.88.99.1", "6to4 relay"],
    ["192.168.1.1", "private"],
    ["198.18.0.1", "benchmarking"],
    ["198.51.100.1", "documentation"],
    ["203.0.113.1", "documentation"],
    ["224.0.0.1", "multicast"],
    ["240.0.0.1", "reserved"],
    ["255.255.255.255", "broadcast"],
    ["::", "unspecified"],
    ["::1", "loopback"],
    ["::ffff:127.0.0.1", "IPv4-mapped loopback"],
    ["::ffff:7f00:1", "IPv4-mapped loopback (hex)"],
    ["::ffff:a9fe:a9fe", "IPv4-mapped metadata"],
    ["::ffff:93.184.215.14", "IPv4-mapped, even public"],
    ["::127.0.0.1", "IPv4-compatible"],
    ["64:ff9b::7f00:1", "NAT64 to loopback"],
    ["64:ff9b:1::a00:1", "local NAT64"],
    ["100::1", "discard"],
    ["2001::1", "Teredo"],
    ["2001:db8::1", "documentation"],
    ["2002:7f00:1::1", "6to4 embedding loopback"],
    ["3fff::1", "documentation"],
    ["fc00::1", "unique local"],
    ["fd00:ec2::254", "AWS metadata (IPv6)"],
    ["fe80::1", "link-local"],
    ["fec0::1", "site-local"],
    ["ff02::1", "multicast"],
    ["not-an-ip", "not an address"],
    ["", "empty"],
  ])("refuses %s (%s)", (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each([
    PUBLIC_V4,
    "8.8.8.8",
    "1.1.1.1",
    "172.32.0.1",
    "100.128.0.1",
    "169.253.255.255",
    PUBLIC_V6,
    "2a00:1450:4001::1",
  ])("allows public unicast %s", (address) => {
    expect(isPublicAddress(address)).toBe(true);
  });
});

describe("parseWebhookUrl (no network)", () => {
  it.each([
    ["https://2130706433/", "decimal IPv4"],
    ["https://0177.0.0.1/", "octal IPv4"],
    ["https://0x7f.1/", "hex IPv4"],
    ["https://127.1/", "short IPv4"],
    ["https://0/", "zero"],
    ["https://①②⑦.0.0.1/", "full-width digits"],
    ["https://127.0.0.1%2e/", "percent-encoded dot"],
    ["https://[::1]/", "IPv6 loopback"],
    ["https://[::ffff:127.0.0.1]/", "IPv4-mapped loopback"],
    ["https://[0:0:0:0:0:ffff:169.254.169.254]/", "IPv4-mapped metadata"],
    ["https://[fd00:ec2::254]/", "AWS IPv6 metadata"],
    ["https://169.254.169.254/latest/meta-data/", "metadata"],
    ["https://169.254.169.254.:443/", "metadata with a trailing dot"],
  ])("refuses %s (%s) as address_not_allowed", (url) => {
    const result = parseWebhookUrl(url);
    expect(result.ok ? undefined : result.error).toBe("address_not_allowed");
  });

  it.each([
    ["http://example.com/hook", "scheme_not_allowed"],
    ["ftp://example.com/", "scheme_not_allowed"],
    ["file:///etc/passwd", "scheme_not_allowed"],
    ["gopher://example.com/", "scheme_not_allowed"],
    ["javascript:alert(1)", "scheme_not_allowed"],
    ["https://user:secret@example.com/", "credentials_not_allowed"],
    ["https://user@example.com/", "credentials_not_allowed"],
    ["https://example.com:22/", "port_not_allowed"],
    ["https://example.com:80/", "port_not_allowed"],
    ["https://localhost/", "host_not_allowed"],
    ["https://api.localhost/", "host_not_allowed"],
    ["https://printer.local/", "host_not_allowed"],
    ["https://metadata.google.internal/", "host_not_allowed"],
    ["https://router.home.arpa/", "host_not_allowed"],
    ["https://intranet/", "host_not_allowed"],
    ["not a url", "invalid_url"],
    [`https://example.com/${"a".repeat(2100)}`, "url_too_long"],
  ])("refuses %s as %s", (url, expected) => {
    const result = parseWebhookUrl(url);
    expect(result.ok ? undefined : result.error).toBe(expected);
  });

  it("accepts https on 443 and 8443, and http only when the policy allows it", () => {
    expect(parseWebhookUrl("https://hooks.example.com/centrava").ok).toBe(true);
    expect(parseWebhookUrl("https://hooks.example.com:8443/centrava").ok).toBe(true);
    expect(parseWebhookUrl(`https://${PUBLIC_V4}/`).ok).toBe(true);
    expect(parseWebhookUrl(`https://[${PUBLIC_V6}]/`).ok).toBe(true);
    const dev = { ...DEFAULT_WEBHOOK_TARGET_POLICY, allowHttp: true, allowedPorts: [80, 443] };
    expect(parseWebhookUrl("http://hooks.example.com/centrava", dev).ok).toBe(true);
  });

  it("reports the port and host it will connect to", () => {
    const result = parseWebhookUrl("https://Hooks.Example.com.:8443/a?b=1#frag");
    expect(result.ok && { host: result.value.host, port: result.value.port }).toEqual({
      host: "hooks.example.com",
      port: 8443,
    });
  });
});

describe("DEVELOPMENT_WEBHOOK_TARGET_POLICY (ALLOW_HTTP_WEBHOOKS, testnet only)", () => {
  const dev = DEVELOPMENT_WEBHOOK_TARGET_POLICY;

  it("allows http, any port and private addresses, for a receiver on the developer's machine", async () => {
    expect(parseWebhookUrl("http://127.0.0.1:3001/hooks", dev).ok).toBe(true);
    expect(parseWebhookUrl("http://[::1]:8080/", dev).ok).toBe(true);
    expect(parseWebhookUrl("https://192.168.1.20:9000/", dev).ok).toBe(true);
    const resolver = resolverOf({ "dev.example.test": ["10.0.0.5"] });
    expect((await checkWebhookTarget("http://dev.example.test:4000/", { policy: dev, resolver })).ok).toBe(true);
  });

  it("still refuses credentials, other schemes and internal names", () => {
    const problem = (raw: string) => {
      const result = parseWebhookUrl(raw, dev);
      return result.ok ? "ok" : result.error;
    };
    expect(problem("http://user:pass@127.0.0.1/")).toBe("credentials_not_allowed");
    expect(problem("ftp://127.0.0.1/")).toBe("scheme_not_allowed");
    expect(problem("http://localhost:3001/")).toBe("host_not_allowed");
  });
});

describe("checkWebhookTarget (DNS)", () => {
  it("refuses names that resolve to internal addresses", async () => {
    const resolver = resolverOf({
      "10.0.0.1.nip.io": ["10.0.0.1"],
      "metadata.example.com": ["169.254.169.254"],
      "v6.example.com": ["::1"],
      "mapped.example.com": ["::ffff:127.0.0.1"],
    });
    for (const host of Object.keys({
      "10.0.0.1.nip.io": 1,
      "metadata.example.com": 1,
      "v6.example.com": 1,
      "mapped.example.com": 1,
    })) {
      expect(await problem(`https://${host}/`, resolver), host).toBe("address_not_allowed");
    }
  });

  it("refuses a name with any internal answer, even next to public ones (rebinding)", async () => {
    const resolver = resolverOf({ "rebind.example.com": [PUBLIC_V4, "127.0.0.1"] });
    expect(await problem("https://rebind.example.com/", resolver)).toBe("address_not_allowed");
  });

  it("returns the first address when every answer is public", async () => {
    const resolver = resolverOf({ "hooks.example.com": [PUBLIC_V4, PUBLIC_V6] });
    const result = await checkWebhookTarget("https://hooks.example.com/", { resolver });
    expect(result.ok && result.value.address).toEqual({ address: PUBLIC_V4, family: 4 });
  });

  it("reports names that do not resolve, empty answers and non-IP answers", async () => {
    expect(await problem("https://nowhere.example.com/")).toBe("dns_failure");
    expect(await problem("https://empty.example.com/", resolverOf({ "empty.example.com": [] }))).toBe("dns_failure");
    expect(await problem("https://odd.example.com/", resolverOf({ "odd.example.com": ["example.org"] }))).toBe(
      "address_not_allowed",
    );
  });

  it("does not resolve IP literals or refused URLs", async () => {
    const resolver = vi.fn(resolverOf({}));
    expect(await problem("https://127.0.0.1/", resolver)).toBe("address_not_allowed");
    expect(await problem("https://localhost/", resolver)).toBe("host_not_allowed");
    expect((await checkWebhookTarget(`https://${PUBLIC_V4}/`, { resolver })).ok).toBe(true);
    expect(resolver).not.toHaveBeenCalled();
  });

  it("stops waiting for a DNS answer when the signal fires", async () => {
    const hanging: HostResolver = () => new Promise(() => {});
    const started = Date.now();
    const result = await checkWebhookTarget("https://slow.example.com/", {
      resolver: hanging,
      signal: AbortSignal.timeout(50),
    });
    expect(result.ok ? undefined : result.error).toBe("timeout");
    expect(Date.now() - started).toBeLessThan(2000);
  });
});
