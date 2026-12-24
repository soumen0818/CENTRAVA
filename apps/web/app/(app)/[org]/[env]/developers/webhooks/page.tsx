import type { Metadata } from "next";
import { WebhooksPage } from "../../../../../../components/developers/webhooks";
import { RequirePermission } from "../../../../../../components/operations/page-parts";

export const metadata: Metadata = { title: "Webhooks · Centrava" };

export default function Page() {
  return (
    <RequirePermission permission="webhooks:read">
      <WebhooksPage />
    </RequirePermission>
  );
}
