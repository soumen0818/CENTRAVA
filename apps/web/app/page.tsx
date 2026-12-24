import { ThemeSwitcher } from "@centrava/ui/react";

export default function HomePage() {
  return (
    <>
      <p role="status" className="border-b border-subtle bg-warning-tint px-6 py-2 text-label text-warning">
        <strong>Testnet only</strong>: Centrava is in early development. Nothing here moves real funds.
      </p>
      <main className="mx-auto flex max-w-3xl flex-col gap-4 px-6 py-12">
        <div className="flex items-center justify-between gap-4">
          <h1 className="text-title">Centrava Dashboard</h1>
          <ThemeSwitcher />
        </div>
        <p className="text-secondary">
          The operations console (deposits, customers, exceptions, reconciliation) is built in Phase 7.
        </p>
      </main>
    </>
  );
}
