import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Building2,
  GitCompareArrows,
  History,
  KeyRound,
  LayoutDashboard,
  type LucideIcon,
  Rocket,
  Scale,
  ScrollText,
  ShieldCheck,
  TriangleAlert,
  UserCog,
  Users,
  Vault,
  Webhook,
} from "lucide-react";
import type { NavIcon as NavIconName } from "../../lib/navigation";

const ICONS: Record<NavIconName, LucideIcon> = {
  overview: LayoutDashboard,
  deposits: ArrowDownToLine,
  customers: Users,
  balances: Scale,
  outflows: ArrowUpFromLine,
  reconciliation: GitCompareArrows,
  exceptions: TriangleAlert,
  "quick-start": Rocket,
  destinations: Vault,
  "api-keys": KeyRound,
  webhooks: Webhook,
  events: ScrollText,
  organization: Building2,
  members: UserCog,
  security: ShieldCheck,
  "audit-log": History,
};

export function NavIcon({ name, className }: { name: NavIconName; className?: string }) {
  const Icon = ICONS[name];
  return <Icon aria-hidden="true" className={className} />;
}
