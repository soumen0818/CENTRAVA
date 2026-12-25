import { LEGAL_VERSION } from "@centrava/schemas/legal";
import { Alert, AlertDescription } from "@centrava/ui/react";
import type { ReactNode } from "react";
import { SUPPORT_EMAIL } from "../../lib/contact";
import { Container, PageIntro } from "./parts";

export interface LegalSection {
  readonly id: string;
  readonly title: string;
  readonly body: ReactNode;
}

const inForceSince = new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "UTC" }).format(
  new Date(`${LEGAL_VERSION}T00:00:00Z`),
);

/** The terms and the privacy policy: a summary, a list of the sections, and numbered sections to refer to. */
export function LegalPage({
  title,
  intro,
  sections,
}: {
  title: string;
  intro: ReactNode;
  sections: readonly LegalSection[];
}) {
  return (
    <>
      <PageIntro title={title}>
        <p>{intro}</p>
        <p className="text-[1rem]">Version of {inForceSince}</p>
      </PageIntro>
      <div className="border-t border-subtle bg-surface">
        <Container className="grid gap-x-16 gap-y-10 py-12 md:py-16 lg:grid-cols-[14rem_minmax(0,1fr)]">
          <nav aria-label="On this page" className="lg:sticky lg:top-24 lg:self-start">
            <h2 className="text-label font-semibold">On this page</h2>
            <ol className="mt-3 flex flex-col border-l border-subtle">
              {sections.map(({ id, title: name }, index) => (
                <li key={id}>
                  <a
                    href={`#${id}`}
                    className="block py-1.5 pl-4 text-body text-secondary underline-offset-4 hover:text-primary hover:underline"
                  >
                    {index + 1}. {name}
                  </a>
                </li>
              ))}
            </ol>
          </nav>
          <div className="flex max-w-[68ch] flex-col gap-12">
            <Alert tone="warning">
              <AlertDescription className="text-primary">
                Draft for the test version of Centrava. A lawyer has not reviewed it yet, and the name and address of
                the company behind the service will be added before the public launch.
              </AlertDescription>
            </Alert>
            {sections.map(({ id, title: name, body }, index) => (
              <section key={id} id={id} className="scroll-mt-24">
                <h2 className="text-[1.375rem] leading-8 font-semibold tracking-[-0.02em]">
                  {index + 1}. {name}
                </h2>
                <div className="mt-3 flex flex-col gap-4 text-pretty text-[1.0625rem] leading-7 text-secondary [&_li]:pl-1 [&_strong]:font-medium [&_strong]:text-primary [&_ul]:flex [&_ul]:list-disc [&_ul]:flex-col [&_ul]:gap-2 [&_ul]:pl-5">
                  {body}
                </div>
              </section>
            ))}
          </div>
        </Container>
      </div>
    </>
  );
}

export function SupportLink() {
  return (
    <a href={`mailto:${SUPPORT_EMAIL}`} className="text-info underline underline-offset-4 hover:no-underline">
      {SUPPORT_EMAIL}
    </a>
  );
}
