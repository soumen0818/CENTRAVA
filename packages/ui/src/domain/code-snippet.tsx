"use client";

import { useState } from "react";
import { cn } from "../lib/cn.js";
import { CopyButton } from "../primitives/copy-button.js";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../primitives/tabs.js";

export interface CodeSample {
  /** Stable key: "curl", "node", "sdk". */
  readonly id: string;
  /** Tab label: "cURL", "Node.js", "SDK". */
  readonly label: string;
  readonly code: string;
}

export interface CodeSnippetProps {
  readonly samples: readonly [CodeSample, ...CodeSample[]];
  /** Accessible name of the code region: "Create a customer". */
  readonly title: string;
  readonly className?: string;
}

function CodeBlock({ code, title }: { code: string; title: string }) {
  return (
    // A named, focusable region: wide code can be scrolled with the keyboard (WCAG 2.1.1).
    // biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard scrolling of wide code.
    <section tabIndex={0} aria-label={title} className="min-w-0 flex-1 overflow-x-auto">
      <pre className="p-4 font-mono text-code text-primary">
        <code>{code}</code>
      </pre>
    </section>
  );
}

/** Code samples with language tabs and a copy button. Keys appear as placeholders only. */
export function CodeSnippet({ samples, title, className }: CodeSnippetProps) {
  const [active, setActive] = useState(samples[0].id);
  const current = samples.find((s) => s.id === active) ?? samples[0];
  const frame = cn("rounded-card border border-subtle bg-elevated", className);

  if (samples.length === 1) {
    return (
      <div data-slot="code-snippet" className={cn(frame, "flex items-start")}>
        <CodeBlock code={current.code} title={title} />
        <div className="shrink-0 p-2">
          <CopyButton value={current.code} label={`Copy code: ${title}`} />
        </div>
      </div>
    );
  }

  return (
    <Tabs data-slot="code-snippet" value={active} onValueChange={setActive} className={frame}>
      <div className="flex items-center justify-between gap-2 pr-2 pl-2">
        <TabsList aria-label={`${title}: language`} className="border-b-0">
          {samples.map((sample) => (
            <TabsTrigger key={sample.id} value={sample.id}>
              {sample.label}
            </TabsTrigger>
          ))}
        </TabsList>
        <CopyButton value={current.code} label={`Copy ${current.label} code: ${title}`} />
      </div>
      {samples.map((sample) => (
        <TabsContent key={sample.id} value={sample.id} className="border-t border-subtle">
          <CodeBlock code={sample.code} title={`${title} (${sample.label})`} />
        </TabsContent>
      ))}
    </Tabs>
  );
}
