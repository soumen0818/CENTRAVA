// Golden fixtures for the strkey codec (P3-T02). The strings are frozen here on purpose: if an SDK
// upgrade ever encodes or decodes differently, the tests fail instead of customers being handed
// wrong addresses.
//
// Where each value comes from (`source`):
// - "sep-23":  the official test cases in SEP-23 v1.4.0 (stellar-protocol, ecosystem/sep-0023.md,
//              updated 2026-09-18); an independent reference, not produced by our SDK
// - "testnet": addresses that real payments were sent to on testnet in the P0 spike, with the
//              network reporting the same ID back as `to_muxed_id`
//              (spikes/p0-protocol-proof/fixtures/p0-t06-w-transfers.json and p0-t08-*.json)
// - "sdk":     produced by @stellar/stellar-sdk 17.5.0 and checked to agree with the two above;
//              these cover the edge IDs the plan requires (0, 1, 2^53+1, 2^63−1, 2^64−1)

export type FixtureSource = "sep-23" | "testnet" | "sdk";

export interface MuxedFixture {
  readonly label: string;
  readonly base: string;
  readonly id: bigint;
  readonly address: string;
  readonly source: FixtureSource;
}

/** SEP-23 reference keys: the same 32 bytes written as an account and as a contract. */
export const SEP23_ACCOUNT = "GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ";
export const SEP23_CONTRACT = "CA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJUWDA";

/** The P0 spike's testnet vault contract and the account that received the M… payments. */
export const TESTNET_VAULT = "CBUXN53FQBBVWURDW7A6CS5ZM4664IHN3OLXMF2VEL2TSWGFQUMFJ23S";
export const TESTNET_ACCOUNT = "GB2RGSCJRKO2O67P4I73VGOTWYI2OIS25GQAZV3SAABUOSOUFSIMH2I7";

const TWO_53_PLUS_1 = 2n ** 53n + 1n; // first integer a JS number cannot hold exactly
const I64_MAX = 2n ** 63n - 1n; // top of the routing ID allocation range
const U64_MAX = 2n ** 64n - 1n;

export const MUXED_CONTRACT_FIXTURES: readonly MuxedFixture[] = [
  {
    label: "sep-23 id 0",
    base: SEP23_CONTRACT,
    id: 0n,
    address: "WA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJUAAAAAAAAAAAAAWWC",
    source: "sep-23",
  },
  {
    label: "sep-23 id 2^63",
    base: SEP23_CONTRACT,
    id: 2n ** 63n,
    address: "WA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVAAAAAAAAAAAACWJY",
    source: "sep-23",
  },
  {
    label: "id 0",
    base: TESTNET_VAULT,
    id: 0n,
    address: "WBUXN53FQBBVWURDW7A6CS5ZM4664IHN3OLXMF2VEL2TSWGFQUMFIAAAAAAAAAAAADE7S",
    source: "sdk",
  },
  {
    label: "id 1",
    base: TESTNET_VAULT,
    id: 1n,
    address: "WBUXN53FQBBVWURDW7A6CS5ZM4664IHN3OLXMF2VEL2TSWGFQUMFIAAAAAAAAAAAAHUOS",
    source: "sdk",
  },
  {
    label: "id 1001",
    base: TESTNET_VAULT,
    id: 1001n,
    address: "WBUXN53FQBBVWURDW7A6CS5ZM4664IHN3OLXMF2VEL2TSWGFQUMFIAAAAAAAAAAD5GO4A",
    source: "testnet",
  },
  {
    label: "id 1002",
    base: TESTNET_VAULT,
    id: 1002n,
    address: "WBUXN53FQBBVWURDW7A6CS5ZM4664IHN3OLXMF2VEL2TSWGFQUMFIAAAAAAAAAAD5L7PA",
    source: "testnet",
  },
  {
    label: "id 2^53+1",
    base: TESTNET_VAULT,
    id: TWO_53_PLUS_1,
    address: "WBUXN53FQBBVWURDW7A6CS5ZM4664IHN3OLXMF2VEL2TSWGFQUMFIABAAAAAAAAAAEPIO",
    source: "sdk",
  },
  {
    label: "random 63-bit id",
    base: TESTNET_VAULT,
    id: 7771594734869694469n,
    address: "WBUXN53FQBBVWURDW7A6CS5ZM4664IHN3OLXMF2VEL2TSWGFQUMFI262IA6FMNCIAUWGE",
    source: "testnet",
  },
  {
    label: "id 2^63-1",
    base: TESTNET_VAULT,
    id: I64_MAX,
    address: "WBUXN53FQBBVWURDW7A6CS5ZM4664IHN3OLXMF2VEL2TSWGFQUMFI7777777777776U2E",
    source: "testnet",
  },
  {
    label: "id 2^64-1",
    base: TESTNET_VAULT,
    id: U64_MAX,
    address: "WBUXN53FQBBVWURDW7A6CS5ZM4664IHN3OLXMF2VEL2TSWGFQUMFJ7777777777774UF6",
    source: "sdk",
  },
];

export const MUXED_ACCOUNT_FIXTURES: readonly MuxedFixture[] = [
  {
    label: "sep-23 id 0",
    base: SEP23_ACCOUNT,
    id: 0n,
    address: "MA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJUAAAAAAAAAAAACJUQ",
    source: "sep-23",
  },
  {
    label: "sep-23 id 2^63",
    base: SEP23_ACCOUNT,
    id: 2n ** 63n,
    address: "MA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVAAAAAAAAAAAAAJLK",
    source: "sep-23",
  },
  {
    label: "id 0",
    base: TESTNET_ACCOUNT,
    id: 0n,
    address: "MB2RGSCJRKO2O67P4I73VGOTWYI2OIS25GQAZV3SAABUOSOUFSIMGAAAAAAAAAAAACPBK",
    source: "sdk",
  },
  {
    label: "id 1",
    base: TESTNET_ACCOUNT,
    id: 1n,
    address: "MB2RGSCJRKO2O67P4I73VGOTWYI2OIS25GQAZV3SAABUOSOUFSIMGAAAAAAAAAAAAG7QK",
    source: "sdk",
  },
  {
    label: "id 1001",
    base: TESTNET_ACCOUNT,
    id: 1001n,
    address: "MB2RGSCJRKO2O67P4I73VGOTWYI2OIS25GQAZV3SAABUOSOUFSIMGAAAAAAAAAAD5HFCY",
    source: "sdk",
  },
  {
    label: "id 1003",
    base: TESTNET_ACCOUNT,
    id: 1003n,
    address: "MB2RGSCJRKO2O67P4I73VGOTWYI2OIS25GQAZV3SAABUOSOUFSIMGAAAAAAAAAAD5OEAY",
    source: "testnet",
  },
  {
    label: "id 1004",
    base: TESTNET_ACCOUNT,
    id: 1004n,
    address: "MB2RGSCJRKO2O67P4I73VGOTWYI2OIS25GQAZV3SAABUOSOUFSIMGAAAAAAAAAAD5RXXY",
    source: "testnet",
  },
  {
    label: "id 2^53+1",
    base: TESTNET_ACCOUNT,
    id: TWO_53_PLUS_1,
    address: "MB2RGSCJRKO2O67P4I73VGOTWYI2OIS25GQAZV3SAABUOSOUFSIMGABAAAAAAAAAAFEWW",
    source: "sdk",
  },
  {
    label: "id 2^63-1",
    base: TESTNET_ACCOUNT,
    id: I64_MAX,
    address: "MB2RGSCJRKO2O67P4I73VGOTWYI2OIS25GQAZV3SAABUOSOUFSIMG77777777777777E4",
    source: "sdk",
  },
  {
    label: "id 2^64-1",
    base: TESTNET_ACCOUNT,
    id: U64_MAX,
    address: "MB2RGSCJRKO2O67P4I73VGOTWYI2OIS25GQAZV3SAABUOSOUFSIMH777777777777573G",
    source: "sdk",
  },
];

/** Invalid strings from SEP-23 v1.4.0, each with the reason the spec gives. */
export const SEP23_INVALID: readonly { readonly address: string; readonly why: string }[] = [
  { address: "GAAAAAAAACGC6", why: "length: 5-byte key" },
  { address: "GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZA", why: "length ≡ 1 mod 8" },
  { address: "GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJUACUSI", why: "length: 36 bytes" },
  { address: "G47QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVP2I", why: "version: algorithm 7" },
  {
    address: "MA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJUAAAAAAAAAAAACJUR",
    why: "unused trailing bit set",
  },
  {
    address: "MA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVAAAAAAAAAAAAAJLKA",
    why: "length ≡ 6 mod 8",
  },
  {
    address: "MA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVAAAAAAAAAAAAAAV75I",
    why: "length: 44 bytes",
  },
  {
    address: "M47QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJUAAAAAAAAAAAACJUQ",
    why: "version: algorithm 7",
  },
  {
    address: "MA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJUAAAAAAAAAAAACJUK===",
    why: "padding",
  },
  { address: "MA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJUAAAAAAAAAAAACJUO", why: "checksum" },
  {
    address: "WA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJUAAAAAAAAAAAAAWWD",
    why: "unused trailing bit set",
  },
  {
    address: "WA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJUAAAAAAAAAAAAAWWCA",
    why: "length ≡ 6 mod 8",
  },
  {
    address: "WA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJUAAAAAAAAAAAAAAIOUI",
    why: "length: 44 bytes",
  },
  {
    address: "W47QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJUAAAAAAAAAAAADXHW",
    why: "version: algorithm 7",
  },
  { address: "WA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJUAAAAAAAAAAAAAWWA", why: "checksum" },
];
