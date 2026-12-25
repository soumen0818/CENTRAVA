import { LogoMark } from "@centrava/ui/brand";
import { DocsLayout } from "fumadocs-ui/layouts/docs";
import type { ReactNode } from "react";
import { source } from "../../lib/source";

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <DocsLayout
      tree={source.getPageTree()}
      nav={{
        title: (
          <span className="flex items-center gap-2 text-[1.0625rem] font-semibold tracking-[-0.03em]">
            <LogoMark className="size-6" />
            Centrava <span className="font-normal text-fd-muted-foreground">Docs</span>
          </span>
        ),
      }}
      githubUrl="https://github.com/soumen0818/CENTRAVA"
    >
      {children}
    </DocsLayout>
  );
}
