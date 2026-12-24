import type { Metadata } from "next";
import { EventsPage } from "../../../../../../components/developers/events";
import { RequirePermission } from "../../../../../../components/operations/page-parts";

export const metadata: Metadata = { title: "Event log · Centrava" };

export default function Page() {
  return (
    <RequirePermission permission="events:read">
      <EventsPage />
    </RequirePermission>
  );
}
