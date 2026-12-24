import type { Metadata } from "next";
import { RequirePermission } from "../../../../../components/operations/page-parts";
import { ReconciliationRunsPage } from "../../../../../components/operations/reconciliation";

export const metadata: Metadata = { title: "Reconciliation · Centrava" };

export default function Page() {
  return (
    <RequirePermission permission="reconciliation:read">
      <ReconciliationRunsPage />
    </RequirePermission>
  );
}
