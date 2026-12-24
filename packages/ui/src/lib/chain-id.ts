/** Helpers for showing Stellar identifiers (design-system §7). Display only: no validation. */

export type StellarAddressKind = "account" | "muxed" | "contract" | "w-address";

const KINDS: Record<string, { kind: StellarAddressKind; label: string }> = {
  G: { kind: "account", label: "Account (G…)" },
  M: { kind: "muxed", label: "Muxed account (M…)" },
  C: { kind: "contract", label: "Contract (C…)" },
  W: { kind: "w-address", label: "Deposit address (W…)" },
};

/** The kind of a Stellar strkey by its first letter, or null when unknown. */
export function addressKind(address: string): { kind: StellarAddressKind; label: string } | null {
  return KINDS[address.charAt(0)] ?? null;
}

/** `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` → `CDLZ…CYSC`. Short values stay whole. */
export function middleTruncate(value: string, head = 4, tail = 4): string {
  if (value.length <= head + tail + 1) return value;
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}
