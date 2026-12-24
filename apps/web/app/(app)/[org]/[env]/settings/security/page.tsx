import type { Metadata } from "next";
import { SecurityPage } from "../../../../../../components/settings/security";

export const metadata: Metadata = { title: "Security · Centrava" };

export default function Page() {
  return <SecurityPage />;
}
