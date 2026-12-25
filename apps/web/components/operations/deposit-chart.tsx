"use client";

import { AmountDisplay, Button, cn, type DataColumn, DataTable } from "@centrava/ui/react";
import { useState } from "react";
import {
  axisLabel,
  axisTicks,
  type Bar,
  barHeight,
  intervalName,
  largest,
  PERIODS,
  type Period,
  shortName,
} from "../../lib/deposit-chart";

/** Which bars get a date below them: few enough to stay apart on a phone. */
const LABEL_EVERY: Record<Period, number> = { "24h": 6, "7d": 1, "30d": 7 };

const deposits = (count: number) => (count === 1 ? "1 deposit" : `${count.toLocaleString("en")} deposits`);

/** Credited amounts over time, in one asset. The table has every number the bars and the pointer show. */
export function DepositChart({
  bars,
  period,
  asset,
}: {
  bars: readonly Bar[];
  period: Period;
  asset: { symbol: string; decimals: number };
}) {
  const [active, setActive] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const ticks = axisTicks(largest(bars));
  const top = ticks.at(-1) ?? 0n;
  const money = (bar: Bar) => (
    <AmountDisplay raw={bar.amount.toString()} decimals={asset.decimals} asset={asset.symbol} precision="trimmed" />
  );
  const shown = active === null ? undefined : bars[active];
  const { interval, label } = PERIODS[period];
  const columns: [DataColumn<Bar>, ...DataColumn<Bar>[]] = [
    {
      id: "when",
      header: interval === "hour" ? "Hour (UTC)" : "Day (UTC)",
      cell: (b) => intervalName(b.start, period),
    },
    { id: "count", header: "Deposits", align: "end", cell: (b) => b.count.toLocaleString("en") },
    { id: "amount", header: "Credited", align: "end", cell: money },
  ];
  return (
    <figure className="flex flex-col gap-3">
      <figcaption className="flex items-center justify-between gap-3 text-caption text-secondary">
        <span>
          {asset.symbol} credited per {interval} (UTC)
        </span>
        <Button variant="link" className="text-caption" aria-pressed={table} onClick={() => setTable(!table)}>
          {table ? "Show as chart" : "Show as table"}
        </Button>
      </figcaption>
      {table ? (
        <div className="max-h-72 overflow-y-auto">
          <DataTable
            label={`Credited in the last ${label}`}
            columns={columns}
            rows={bars.filter((bar) => bar.count > 0).toReversed()}
            rowKey={(bar) => String(bar.start)}
          />
        </div>
      ) : (
        <div
          role="img"
          aria-label={`Bar chart of the last ${label}. "Show as table" lists the same amounts.`}
          className="grid grid-cols-[auto_1fr] gap-x-3 text-caption text-secondary tabular-nums"
        >
          <div className="relative h-44 text-right">
            {/* Gives the column the width of its longest label. */}
            {ticks.map((tick) => (
              <span key={tick.toString()} className="invisible block h-0">
                {axisLabel(tick, asset.decimals)}
              </span>
            ))}
            {ticks.map((tick) => (
              <span
                key={`${tick}-label`}
                className="absolute right-0 translate-y-1/2 leading-none"
                style={{ bottom: `${barHeightOf(tick, top)}%` }}
              >
                {axisLabel(tick, asset.decimals)}
              </span>
            ))}
          </div>
          <div className="relative h-44" onPointerLeave={() => setActive(null)}>
            {ticks.map((tick) => (
              <span
                key={tick.toString()}
                className={cn("absolute inset-x-0 border-t border-subtle", tick === 0n && "border-medium")}
                style={{ bottom: `${barHeightOf(tick, top)}%` }}
              />
            ))}
            <div className="absolute inset-0 flex">
              {bars.map((bar, index) => (
                <div
                  key={bar.start}
                  className="flex flex-1 items-end justify-center px-px"
                  // The whole column answers to the pointer, not only the painted bar.
                  onPointerEnter={() => setActive(index)}
                  onPointerDown={() => setActive(index)}
                >
                  <div
                    className={cn(
                      "w-full max-w-6 rounded-t-[3px] transition-colors duration-100",
                      active === null || active === index ? "bg-accent" : "bg-chart-muted",
                    )}
                    style={{ height: `${barHeight(bar.amount, top)}%` }}
                  />
                </div>
              ))}
            </div>
            {shown && active !== null ? (
              <div
                className="pointer-events-none absolute top-0 z-10 rounded-control border border-subtle bg-surface px-2.5 py-1.5 whitespace-nowrap shadow-popover"
                style={
                  active < bars.length / 2
                    ? { left: `calc(${((active + 1) / bars.length) * 100}% + 4px)` }
                    : { right: `calc(${((bars.length - active) / bars.length) * 100}% + 4px)` }
                }
              >
                <span className="block text-label font-semibold text-primary">{money(shown)}</span>
                <span className="block">
                  {intervalName(shown.start, period)}, {deposits(shown.count)}
                </span>
              </div>
            ) : null}
          </div>
          <div className="col-start-2 mt-2 flex">
            {bars.map((bar, index) => (
              <span key={bar.start} className="flex flex-1 justify-center">
                {(bars.length - 1 - index) % LABEL_EVERY[period] === 0 ? (
                  <span
                    className={cn(
                      "w-0 text-center",
                      period === "7d" && (bars.length - 1 - index) % 2 === 1 && "max-sm:hidden",
                    )}
                  >
                    <span className="inline-block -translate-x-1/2 whitespace-nowrap">
                      {shortName(bar.start, period)}
                    </span>
                  </span>
                ) : null}
              </span>
            ))}
          </div>
        </div>
      )}
    </figure>
  );
}

const barHeightOf = (tick: bigint, top: bigint) => (top === 0n ? 0 : Number((tick * 1000n) / top) / 10);
