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
      links={[
        {
          type: "custom",
          // A plain link: the website is another app, outside this one's base path.
          children: (
            <a href="/" className="px-2 py-1.5 text-sm text-fd-muted-foreground hover:text-fd-foreground">
              Back to the website
            </a>
          ),
        },
      ]}
      githubUrl="https://github.com/soumen0818/CENTRAVA"
    >
      {children}
    </DocsLayout>
  );
}
