import type { Metadata } from "next";
import { OverviewPage } from "../../../../../components/operations/overview";

export const metadata: Metadata = { title: "Overview · Centrava" };

export default function Page() {
  return <OverviewPage />;
}
