import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ExceptionPage } from "../../../../../../components/operations/exceptions";
import { RequirePermission } from "../../../../../../components/operations/page-parts";
import { isPublicId } from "../../../../../../lib/list-filters";

export const metadata: Metadata = { title: "Exception · Centrava" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isPublicId(id, "exc")) notFound();
  return (
    <RequirePermission permission="exceptions:read">
      <ExceptionPage id={id} />
    </RequirePermission>
  );
}
