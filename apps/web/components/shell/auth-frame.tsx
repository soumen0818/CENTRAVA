import { Logo, ThemeSwitcher } from "@centrava/ui/react";
import type { ReactNode } from "react";
import { EnvironmentBanner } from "./environment-banner";

/** One payment as Centrava writes it down. A drawing, not data: the numbers are made up. */
function ExampleEntry() {
  return (
    <figure className="flex max-w-md flex-col gap-3">
      <figcaption className="text-caption text-brand-panel-muted">Example of a ledger entry</figcaption>
      <dl className="grid grid-cols-[1fr_auto] gap-y-3 border-t border-[rgb(255_255_255/0.18)] pt-4 text-body tabular-nums">
        <dt className="text-brand-panel-muted">Received in your vault</dt>
        <dd className="text-right">125.0000000 USDC</dd>
        <dt className="text-brand-panel-muted">Owed to user_8842</dt>
        <dd className="text-right">125.0000000 USDC</dd>
        <dt className="border-t border-[rgb(255_255_255/0.18)] pt-3 font-medium">Difference</dt>
        <dd className="border-t border-[rgb(255_255_255/0.18)] pt-3 text-right font-medium">
          {/* The double line under a total: accounts that are closed and agree. */}
          <span className="border-b-[3px] border-double pb-0.5">0.0000000</span>
        </dd>
      </dl>
    </figure>
  );
}

/** Pages outside an organization: the form on one side, what the product does on the other. */
export function AuthFrame({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col">
      <EnvironmentBanner environment="testnet" />
      <div className="grid flex-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="flex flex-col px-6 py-6 sm:px-10">
          <div className="flex items-center justify-between gap-4">
            <Logo className="text-[1.25rem]" />
            <ThemeSwitcher />
          </div>
          <main className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center gap-6 py-12">{children}</main>
        </div>
        <aside
          aria-label="About Centrava"
          className="hidden flex-col justify-center gap-16 bg-brand-panel p-12 text-brand-panel lg:flex xl:p-16"
        >
          <p className="max-w-lg text-[2rem] leading-[2.625rem] font-medium tracking-[-0.03em]">
            <span className="block">Know whose deposit it is.</span>
            <span className="block text-brand-panel-muted">Prove that every balance is right.</span>
          </p>
          <ExampleEntry />
        </aside>
      </div>
    </div>
  );
}
