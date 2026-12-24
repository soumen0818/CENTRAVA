import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { CustomerPage } from "../../../../../../components/operations/customers";
import { RequirePermission } from "../../../../../../components/operations/page-parts";
import { isPublicId } from "../../../../../../lib/list-filters";

export const metadata: Metadata = { title: "Customer · Centrava" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isPublicId(id, "cus")) notFound();
  return (
    <RequirePermission permission="customers:read">
      <CustomerPage id={id} />
    </RequirePermission>
  );
}
