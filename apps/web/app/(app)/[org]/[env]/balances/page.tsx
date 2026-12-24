import type { Metadata } from "next";
import { BalancesPage } from "../../../../../components/operations/balances";
import { RequirePermission } from "../../../../../components/operations/page-parts";

export const metadata: Metadata = { title: "Balances · Centrava" };

export default function Page() {
  return (
    <RequirePermission permission="balances:read">
      <BalancesPage />
    </RequirePermission>
  );
}
