import Link from "next/link";
import type { ReactNode } from "react";
import { DOCS_PATH } from "../../lib/navigation";

interface SiteLinkProps {
  readonly href: string;
  readonly children: ReactNode;
  readonly className?: string;
  readonly "aria-label"?: string;
  readonly "aria-current"?: "page" | undefined;
}

/** A link that may leave this app. The documentation is another one, so the browser loads it itself. */
export function SiteLink({ href, ...props }: SiteLinkProps) {
  if (href === DOCS_PATH || href.startsWith(`${DOCS_PATH}/`) || href.startsWith("mailto:"))
    return <a href={href} {...props} />;
  return <Link href={href} {...props} />;
}
