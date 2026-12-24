import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { RequirePermission } from "../../../../../../components/operations/page-parts";
import { ReconciliationRunPage } from "../../../../../../components/operations/reconciliation";
import { isPublicId } from "../../../../../../lib/list-filters";

export const metadata: Metadata = { title: "Reconciliation run · Centrava" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isPublicId(id, "rec")) notFound();
  return (
    <RequirePermission permission="reconciliation:read">
      <ReconciliationRunPage id={id} />
    </RequirePermission>
  );
}
