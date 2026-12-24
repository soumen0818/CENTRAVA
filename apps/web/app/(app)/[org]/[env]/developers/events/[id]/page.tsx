import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { EventPage } from "../../../../../../../components/developers/events";
import { RequirePermission } from "../../../../../../../components/operations/page-parts";
import { isPublicId } from "../../../../../../../lib/list-filters";

export const metadata: Metadata = { title: "Event · Centrava" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isPublicId(id, "evt")) notFound();
  return (
    <RequirePermission permission="events:read">
      <EventPage id={id} />
    </RequirePermission>
  );
}
