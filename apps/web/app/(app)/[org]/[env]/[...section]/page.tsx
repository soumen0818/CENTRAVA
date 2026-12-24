// Placeholder for every page in the navigation until its Phase 7 task builds it. Unknown paths 404.
import { EmptyState } from "@centrava/ui/react";
import { Construction } from "lucide-react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { findNavItem } from "../../../../../lib/navigation";

interface Props {
  params: Promise<{ org: string; env: string; section: string[] }>;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { section } = await params;
  const item = findNavItem(section.join("/"));
  return { title: item ? `${item.label} · Centrava` : "Centrava" };
}

export default async function SectionPlaceholder({ params }: Props) {
  const { section } = await params;
  const item = findNavItem(section.join("/"));
  if (item === undefined) notFound();
  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-title">{item.label}</h1>
      <EmptyState icon={<Construction />} title="Not built yet" description="This page is still in development." />
    </div>
  );
}
