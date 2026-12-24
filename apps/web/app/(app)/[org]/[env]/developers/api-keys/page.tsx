import type { Metadata } from "next";
import { ApiKeysPage } from "../../../../../../components/developers/api-keys";
import { RequirePermission } from "../../../../../../components/operations/page-parts";

export const metadata: Metadata = { title: "API keys · Centrava" };

export default function Page() {
  return (
    <RequirePermission permission="api_keys:read">
      <ApiKeysPage />
    </RequirePermission>
  );
}
