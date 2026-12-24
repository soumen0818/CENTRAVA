import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { OutflowPage } from "../../../../../../components/operations/outflows";
import { RequirePermission } from "../../../../../../components/operations/page-parts";
import { isPublicId } from "../../../../../../lib/list-filters";

export const metadata: Metadata = { title: "Outflow · Centrava" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isPublicId(id, "out")) notFound();
  return (
    <RequirePermission permission="outflows:read">
      <OutflowPage id={id} />
    </RequirePermission>
  );
}
