import type { Metadata } from "next";
import { RequirePermission } from "../../../../../../components/operations/page-parts";
import { AuditLogPage } from "../../../../../../components/settings/audit-log";

export const metadata: Metadata = { title: "Audit log · Centrava" };

export default function Page() {
  return (
    <RequirePermission permission="audit:read">
      <AuditLogPage />
    </RequirePermission>
  );
}
