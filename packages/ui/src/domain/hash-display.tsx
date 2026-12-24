import { ChainValue } from "./chain-value.js";

export interface HashDisplayProps {
  readonly hash: string;
  readonly truncate?: boolean;
  /** The API's `explorer_url` (null on a local network). */
  readonly explorerUrl?: string | null;
  /** What the hash identifies, for labels: "transaction hash" (default). */
  readonly noun?: string;
  readonly className?: string;
}

/** A transaction (or other) hash: `a1b2c3…d4e5f6`, copy, explorer link (design-system §7). */
export function HashDisplay({
  hash,
  truncate = true,
  explorerUrl,
  noun = "transaction hash",
  className,
}: HashDisplayProps) {
  return (
    <ChainValue
      value={hash}
      truncate={truncate}
      head={6}
      tail={6}
      noun={noun}
      explorerUrl={explorerUrl}
      className={className}
    />
  );
}
