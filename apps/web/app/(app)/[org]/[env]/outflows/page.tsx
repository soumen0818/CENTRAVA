import type { Metadata } from "next";
import { OutflowsPage } from "../../../../../components/operations/outflows";
import { RequirePermission } from "../../../../../components/operations/page-parts";

export const metadata: Metadata = { title: "Outflows · Centrava" };

export default function Page() {
  return (
    <RequirePermission permission="outflows:read">
      <OutflowsPage />
    </RequirePermission>
  );
}
