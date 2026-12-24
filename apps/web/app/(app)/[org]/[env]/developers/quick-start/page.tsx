import type { Metadata } from "next";
import { QuickStartPage } from "../../../../../../components/developers/quick-start";
import { RequirePermission } from "../../../../../../components/operations/page-parts";
import { publicApiUrl } from "../../../../../../lib/env";

export const metadata: Metadata = { title: "Quick start · Centrava" };

// Awaiting the parameters keeps this out of the build: API_PUBLIC_URL is read on each request.
export default async function Page({ params }: { params: Promise<{ org: string }> }) {
  await params;
  return (
    <RequirePermission permission="deposits:read">
      <QuickStartPage apiUrl={publicApiUrl()} />
    </RequirePermission>
  );
}
