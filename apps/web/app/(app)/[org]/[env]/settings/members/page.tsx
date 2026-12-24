import type { Metadata } from "next";
import { RequirePermission } from "../../../../../../components/operations/page-parts";
import { MembersPage } from "../../../../../../components/settings/members";

export const metadata: Metadata = { title: "Members · Centrava" };

export default function Page() {
  return (
    <RequirePermission permission="members:read">
      <MembersPage />
    </RequirePermission>
  );
}
