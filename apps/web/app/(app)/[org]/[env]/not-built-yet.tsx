import { EmptyState } from "@centrava/ui/react";
import { Construction } from "lucide-react";

export function NotBuiltYet() {
  return <EmptyState icon={<Construction />} title="Not built yet" description="This page is still in development." />;
}
