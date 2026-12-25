import { DocsBody, DocsDescription, DocsPage, DocsTitle } from "fumadocs-ui/layouts/docs/page";
import defaultMdxComponents from "fumadocs-ui/mdx";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ApiOperation } from "../../../components/api-operation";
import { source } from "../../../lib/source";

interface Props {
  readonly params: Promise<{ slug?: string[] }>;
}

// Every page is built in advance; any other address is a 404.
export const dynamicParams = false;

export function generateStaticParams() {
  return source.generateParams();
}

export default async function Page({ params }: Props) {
  const page = source.getPage((await params).slug);
  if (!page) notFound();
  if (page.type === "openapi") {
    return (
      <DocsPage full toc={page.data.toc}>
        <DocsTitle>{page.data.title}</DocsTitle>
        <DocsBody>
          <ApiOperation {...page.data.getOpenAPIPageProps()} />
        </DocsBody>
      </DocsPage>
    );
  }
  const { body: Content, toc } = await page.data.load();
  return (
    <DocsPage toc={toc}>
      <DocsTitle>{page.data.title}</DocsTitle>
      <DocsDescription>{page.data.description}</DocsDescription>
      <DocsBody>
        <Content components={defaultMdxComponents} />
      </DocsBody>
    </DocsPage>
  );
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const page = source.getPage((await params).slug);
  if (!page) notFound();
  return { title: page.data.title ?? "Centrava Docs", description: page.data.description ?? null };
}
