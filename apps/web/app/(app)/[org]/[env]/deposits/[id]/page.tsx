import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { DepositPage } from "../../../../../../components/operations/deposits";
import { RequirePermission } from "../../../../../../components/operations/page-parts";
import { isPublicId } from "../../../../../../lib/list-filters";

export const metadata: Metadata = { title: "Deposit · Centrava" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isPublicId(id, "dep")) notFound();
  return (
    <RequirePermission permission="deposits:read">
      <DepositPage id={id} />
    </RequirePermission>
  );
}
