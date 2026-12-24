import type { Metadata } from "next";
import { ExceptionsPage } from "../../../../../components/operations/exceptions";
import { RequirePermission } from "../../../../../components/operations/page-parts";

export const metadata: Metadata = { title: "Exceptions · Centrava" };

export default function Page() {
  return (
    <RequirePermission permission="exceptions:read">
      <ExceptionsPage />
    </RequirePermission>
  );
}
