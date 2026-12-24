import type { Metadata } from "next";
import { OrganizationPage } from "../../../../../../components/settings/organization";

export const metadata: Metadata = { title: "Organization · Centrava" };

export default function Page() {
  return <OrganizationPage />;
}
