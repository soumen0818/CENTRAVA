import type { Metadata } from "next";
import { DepositsPage } from "../../../../../components/operations/deposits";
import { RequirePermission } from "../../../../../components/operations/page-parts";

export const metadata: Metadata = { title: "Deposits · Centrava" };

export default function Page() {
  return (
    <RequirePermission permission="deposits:read">
      <DepositsPage />
    </RequirePermission>
  );
}
