import { FlaskConical } from "lucide-react";
import type { EnvironmentName } from "../../lib/navigation";

/**
 * Testnet must be unmistakable (ux §5): a full-width bar on every testnet page, above everything,
 * that cannot be dismissed. Mainnet shows no bar; the environment switcher still names it.
 */
export function EnvironmentBanner({ environment }: { environment: EnvironmentName }) {
  if (environment !== "testnet") return null;
  return (
    <div
      data-testid="environment-banner"
      className="flex items-center justify-center gap-2 border-b border-transparent bg-warning-tint px-4 py-1.5 text-center text-label text-warning"
    >
      <FlaskConical aria-hidden="true" className="size-4 shrink-0" />
      <p>
        <strong>Testnet</strong>: test assets only.
        <span className="max-sm:sr-only"> Nothing here moves real funds.</span>
      </p>
    </div>
  );
}
