import { cn } from "@centrava/ui/react";

// What Centrava does, as one picture: each payment on the network meets its entry in the ledger, and the
// two sides end with the same total. Made-up numbers that really add up. Only for the petrol brand panel.
const PAYMENTS = [
  { address: "W…VJYYEI", amount: "125.00", owner: "user_8842", held: false },
  { address: "W…K4QT2M", amount: "1,200.00", owner: "user_5590", held: false },
  { address: "W…9ZRB7C", amount: "40.50", owner: "user_3107", held: false },
  { address: "No number", amount: "86.75", owner: "Held for review", held: true },
] as const;
const TOTAL = "1,452.25";

/** One row after the other, once, when the page opens (board-* in globals.css). */
const delay = (row: number, part: number) => ({ animationDelay: `${250 + row * 260 + part * 140}ms` });

/** The two columns mirror each other and meet at the line between them, as the halves of the logo do. */
export function MatchingBoard({ className, compact = false }: { className?: string; compact?: boolean }) {
  return (
    <figure className={cn("w-full text-brand-panel", className)}>
      <div className="overflow-hidden rounded-modal border border-[rgb(255_255_255/0.16)] bg-[rgb(255_255_255/0.05)]">
        <table className="w-full table-fixed border-collapse text-body tabular-nums">
          <caption className="sr-only">Four payments on the network and their entries in the ledger</caption>
          <colgroup>
            <col />
            <col className="w-10 sm:w-16" />
            <col />
          </colgroup>
          <thead>
            <tr className="border-b border-[rgb(255_255_255/0.16)] text-label">
              <th scope="col" className="py-3.5 pl-4 text-right font-medium sm:pl-6">
                On the network
              </th>
              <td />
              <th scope="col" className="py-3.5 pr-4 text-left font-medium sm:pr-6">
                In your ledger
              </th>
            </tr>
          </thead>
          <tbody>
            {PAYMENTS.map(({ address, amount, owner, held }, row) => (
              <tr key={address}>
                <td className="py-3 pl-4 text-right sm:pl-6">
                  <div className="board-in flex flex-col" style={delay(row, 0)}>
                    <span className={cn("text-caption text-brand-panel-muted", !held && "font-mono")}>{address}</span>
                    <span className="text-[1rem] leading-6 font-medium">{amount}</span>
                  </div>
                </td>
                <td aria-hidden="true" className="px-1.5 sm:px-2.5">
                  <div className="board-line flex items-center" style={delay(row, 1)}>
                    <span className={cn("size-1.5 rounded-full", held ? "bg-[#f0b95b]" : "bg-[#9bd3d8]")} />
                    <span className={cn("h-px flex-1", held ? "bg-[#f0b95b]" : "bg-[#9bd3d8]")} />
                    <span className={cn("size-1.5 rounded-full", held ? "bg-[#f0b95b]" : "bg-[#9bd3d8]")} />
                  </div>
                </td>
                <td className="py-3 pr-4 sm:pr-6">
                  <div className="board-in flex flex-col" style={delay(row, 2)}>
                    <span className={cn("text-caption", held ? "text-[#f0b95b]" : "font-mono text-brand-panel-muted")}>
                      {owner}
                    </span>
                    <span className="text-[1rem] leading-6 font-medium">{amount}</span>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t border-[rgb(255_255_255/0.16)]">
              <td className="py-3 pl-4 text-right sm:pl-6">
                <span className="block text-caption text-brand-panel-muted">Vault total</span>
                <span className="text-[1rem] leading-6 font-medium">{TOTAL}</span>
              </td>
              <td />
              <td className="py-3 pr-4 sm:pr-6">
                <span className="block text-caption text-brand-panel-muted">Ledger total</span>
                <span className="text-[1rem] leading-6 font-medium">{TOTAL}</span>
              </td>
            </tr>
            <tr className="bg-[rgb(255_255_255/0.07)]">
              <th scope="row" className="py-4 pl-4 text-right text-[1rem] font-medium sm:pl-6">
                Difference
              </th>
              <td />
              <td className="py-4 pr-4 sm:pr-6">
                {/* The double line under a total: accounts that are closed and agree. */}
                <span className="border-b-[3px] border-double pb-0.5 text-[1.125rem] font-semibold">0.00 USDC</span>
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
      <figcaption className={compact ? "sr-only" : "mt-3 text-label font-normal text-brand-panel-muted"}>
        An example in USDC. A payment without a customer number is recorded too, and waits for your team.
      </figcaption>
    </figure>
  );
}
