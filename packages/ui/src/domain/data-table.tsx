import type { ReactNode } from "react";
import { cn } from "../lib/cn.js";
import { Skeleton } from "../primitives/skeleton.js";

export interface DataColumn<T> {
  readonly id: string;
  readonly header: string;
  readonly cell: (row: T) => ReactNode;
  /** `end` for numbers (design-system §7). */
  readonly align?: "start" | "end";
  /** Hide the column on screens narrower than this. The detail page shows everything. */
  readonly hideBelow?: "md" | "lg" | "xl";
  /** A column only for phones, usually combining columns that are hidden there. */
  readonly phoneOnly?: boolean;
}

export interface DataTableProps<T> {
  /** Accessible name: "Deposits". */
  readonly label: string;
  /** The first column names its row: put the link to the record there. */
  readonly columns: readonly [DataColumn<T>, ...DataColumn<T>[]];
  readonly rows: readonly T[];
  readonly rowKey: (row: T) => string;
  /** Older rows are shown while new ones load. */
  readonly busy?: boolean;
  readonly className?: string;
}

const HIDE = { md: "hidden md:table-cell", lg: "hidden lg:table-cell", xl: "hidden xl:table-cell" } as const;

const cellClass = (column: Pick<DataColumn<never>, "align" | "hideBelow" | "phoneOnly">) =>
  cn(
    "px-2 py-2.5 md:px-4",
    column.align === "end" ? "text-right" : "text-left",
    column.hideBelow && HIDE[column.hideBelow],
    column.phoneOnly && "md:hidden",
  );

/**
 * A list of records. Filtering, order and pages belong to the API (cursor pages, newest first), so
 * this only renders: a real <table>, so screen readers announce headers with every cell.
 */
export function DataTable<T>({ label, columns, rows, rowKey, busy = false, className }: DataTableProps<T>) {
  return (
    <div
      data-slot="data-table"
      // `relative` keeps the absolutely positioned sr-only text inside: without it, that text widens the page.
      className={cn("relative overflow-x-auto rounded-card border border-subtle bg-surface", className)}
    >
      <table aria-label={label} aria-busy={busy} className={cn("w-full border-collapse", busy && "opacity-60")}>
        <thead>
          <tr className="border-b border-subtle bg-elevated/50">
            {columns.map((column) => (
              <th
                key={column.id}
                scope="col"
                className={cn(cellClass(column), "py-2 text-caption whitespace-nowrap text-secondary")}
              >
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={rowKey(row)}
              className="border-b border-subtle last:border-b-0 transition-colors duration-100 hover:bg-elevated/60"
            >
              {columns.map((column, index) =>
                index === 0 ? (
                  <th key={column.id} scope="row" className={cn(cellClass(column), "font-normal")}>
                    {column.cell(row)}
                  </th>
                ) : (
                  <td key={column.id} className={cellClass(column)}>
                    {column.cell(row)}
                  </td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function DataTableSkeleton({ label, rows = 6 }: { label: string; rows?: number }) {
  return (
    <div role="status" className="flex flex-col gap-4 rounded-card border border-subtle bg-surface p-4">
      <span className="sr-only">Loading {label}…</span>
      {Array.from({ length: rows }, (_, index) => (
        <Skeleton key={index} className="h-5 w-full" />
      ))}
    </div>
  );
}
