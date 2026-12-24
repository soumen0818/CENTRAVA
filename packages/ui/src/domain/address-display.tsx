import { addressKind } from "../lib/chain-id.js";
import { ChainValue } from "./chain-value.js";

export interface AddressDisplayProps {
  readonly address: string;
  /** Middle-truncate (`CDLZ…CYSC`, tables; default) or show in full (detail views). */
  readonly truncate?: boolean;
  readonly explorerUrl?: string | null;
  /** Show the W/M/C/G type label (default true). */
  readonly showKind?: boolean;
  readonly className?: string;
}

/** A Stellar address: type label, monospace value, copy, explorer link (design-system §7). */
export function AddressDisplay({
  address,
  truncate = true,
  explorerUrl,
  showKind = true,
  className,
}: AddressDisplayProps) {
  const kind = showKind ? addressKind(address) : null;
  return (
    <ChainValue
      value={address}
      truncate={truncate}
      head={4}
      tail={4}
      noun="address"
      explorerUrl={explorerUrl}
      className={className}
      prefix={
        kind ? (
          <abbr
            title={kind.label}
            className="rounded-badge border border-subtle px-1 font-mono text-caption text-secondary no-underline"
          >
            {address.charAt(0)}
          </abbr>
        ) : null
      }
    />
  );
}
