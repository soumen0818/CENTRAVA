import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { WebhookPage } from "../../../../../../../components/developers/webhooks";
import { RequirePermission } from "../../../../../../../components/operations/page-parts";
import { isPublicId } from "../../../../../../../lib/list-filters";

export const metadata: Metadata = { title: "Webhook endpoint · Centrava" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isPublicId(id, "we")) notFound();
  return (
    <RequirePermission permission="webhooks:read">
      <WebhookPage id={id} />
    </RequirePermission>
  );
}
