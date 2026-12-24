import type { Metadata } from "next";
import { CustomersPage } from "../../../../../components/operations/customers";
import { RequirePermission } from "../../../../../components/operations/page-parts";

export const metadata: Metadata = { title: "Customers · Centrava" };

export default function Page() {
  return (
    <RequirePermission permission="customers:read">
      <CustomersPage />
    </RequirePermission>
  );
}
