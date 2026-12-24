import type { Metadata } from "next";
import { DestinationsPage } from "../../../../../../components/developers/destinations";
import { RequirePermission } from "../../../../../../components/operations/page-parts";

export const metadata: Metadata = { title: "Destinations · Centrava" };

export default function Page() {
  return (
    <RequirePermission permission="destinations:read">
      <DestinationsPage />
    </RequirePermission>
  );
}
