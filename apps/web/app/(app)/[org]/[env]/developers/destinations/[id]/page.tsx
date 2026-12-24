import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { DestinationPage } from "../../../../../../../components/developers/destinations";
import { RequirePermission } from "../../../../../../../components/operations/page-parts";
import { isPublicId } from "../../../../../../../lib/list-filters";

export const metadata: Metadata = { title: "Destination · Centrava" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isPublicId(id, "dst")) notFound();
  return (
    <RequirePermission permission="destinations:read">
      <DestinationPage id={id} />
    </RequirePermission>
  );
}
