import { DocsLayout } from "fumadocs-ui/layouts/docs";
import type { ReactNode } from "react";
import { source } from "../../lib/source";

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <DocsLayout
      tree={source.getPageTree()}
      nav={{ title: "Centrava Docs" }}
      githubUrl="https://github.com/soumen0818/CENTRAVA"
    >
      {children}
    </DocsLayout>
  );
}
