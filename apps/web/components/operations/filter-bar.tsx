"use client";

import { Alert, AlertDescription, Button, Input, Label, Select } from "@centrava/ui/react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { type FormEvent, type ReactNode, useState } from "react";
import { type FilterName, type FilterValues, filterSearch, type ParsedFilters } from "../../lib/list-filters";

export type FilterField = { readonly name: string; readonly label: string } & (
  | {
      readonly kind: "select";
      readonly options: readonly (readonly [value: string, label: string])[];
      /** What the list shows without a choice. Default: "All". */
      readonly none?: string;
    }
  | { readonly kind: "date" }
  | {
      readonly kind: "text";
      readonly pattern?: string;
      /** Said by the browser when the value does not match `pattern`. */
      readonly hint?: string;
      readonly inputMode?: "numeric";
    }
);

export interface FilterBarProps {
  readonly fields: readonly FilterField[];
  /** Rarely used filters, folded away unless one is set. */
  readonly moreFields?: readonly FilterField[];
  readonly filters: ParsedFilters;
  /** What the form shows for a filter, when that is not its URL value. */
  readonly shown?: Readonly<Record<string, string | undefined>>;
  /** Turns what was typed into URL values; throws an Error whose message explains a problem. */
  readonly resolve?: (typed: Record<string, string>) => Promise<FilterValues>;
}

const NAMES: Record<FilterName, string> = {
  status: "status",
  delivery_status: "status",
  run_status: "result",
  exception_status: "status",
  exception_type: "type",
  severity: "severity",
  exception: "exception",
  type: "event type",
  action: "action",
  actor: "person or key",
  kind: "kind",
  customer: "customer",
  deposit_address: "deposit address",
  destination: "destination",
  asset: "asset",
  transaction_hash: "transaction hash",
  from: "from date",
  to: "to date",
  ledger_from: "from ledger",
  ledger_to: "to ledger",
};

function Field({ field, value }: { field: FilterField; value: string }) {
  const id = `filter-${field.name}`;
  let control: ReactNode;
  if (field.kind === "select") {
    // A value outside the list (say, an archived destination) stays selected instead of vanishing.
    const known = value === "" || field.options.some(([option]) => option === value);
    control = (
      <Select id={id} name={field.name} defaultValue={value}>
        <option value="">{field.none ?? "All"}</option>
        {known ? null : <option value={value}>{value}</option>}
        {field.options.map(([option, label]) => (
          <option key={option} value={option}>
            {label}
          </option>
        ))}
      </Select>
    );
  } else if (field.kind === "date") {
    control = <Input id={id} name={field.name} type="date" defaultValue={value} />;
  } else {
    control = (
      <Input
        id={id}
        name={field.name}
        defaultValue={value}
        spellCheck={false}
        autoComplete="off"
        {...(field.pattern ? { pattern: field.pattern } : {})}
        {...(field.hint ? { title: field.hint } : {})}
        {...(field.inputMode ? { inputMode: field.inputMode } : {})}
      />
    );
  }
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Label htmlFor={id}>{field.label}</Label>
      {control}
    </div>
  );
}

const GRID = "grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6";

/** Filters as a form. Applying them changes the URL; the list follows the URL. */
export function FilterBar({ fields, moreFields = [], filters, shown = {}, resolve }: FilterBarProps) {
  const pathname = usePathname();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const values: Record<string, string | undefined> = { ...filters.values, ...shown };
  const currentValue = (field: FilterField) => values[field.name] ?? "";
  const active = Object.keys(filters.values).length + filters.invalid.length > 0;

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const typed: Record<string, string> = {};
    for (const [name, value] of new FormData(event.currentTarget)) {
      if (typeof value === "string" && value.trim() !== "") typed[name] = value.trim();
    }
    if (typed["from"] && typed["to"] && typed["from"] > typed["to"]) {
      return setError("The from date is after the to date.");
    }
    setError(null);
    setBusy(true);
    try {
      const next = resolve ? await resolve(typed) : typed;
      router.push(`${pathname}${filterSearch(next)}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The filter could not be applied. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      // New URL, new defaults: the fields always show what the list is filtered by.
      key={JSON.stringify([values, fields.map((f) => (f.kind === "select" ? f.options.length : 0))])}
      method="post"
      onSubmit={onSubmit}
      aria-label="Filters"
      className="flex flex-col gap-3"
    >
      <div className={GRID}>
        {fields.map((field) => (
          <Field key={field.name} field={field} value={currentValue(field)} />
        ))}
      </div>
      {moreFields.length > 0 ? (
        <details open={moreFields.some((field) => currentValue(field) !== "")}>
          <summary className="w-fit cursor-pointer text-label text-secondary">More filters</summary>
          <div className={`mt-3 ${GRID}`}>
            {moreFields.map((field) => (
              <Field key={field.name} field={field} value={currentValue(field)} />
            ))}
          </div>
        </details>
      ) : null}
      {error ? (
        <p role="alert" className="text-label text-danger">
          {error}
        </p>
      ) : null}
      {filters.invalid.length > 0 ? (
        <Alert tone="warning" role="alert">
          <AlertDescription className="text-primary">
            This link has a filter that cannot be used and was ignored:{" "}
            {filters.invalid.map((name) => NAMES[name]).join(", ")}. The list below is not filtered by it.
          </AlertDescription>
        </Alert>
      ) : null}
      <div className="flex gap-2">
        <Button type="submit" size="sm" variant="secondary" disabled={busy}>
          {busy ? "Applying…" : "Apply filters"}
        </Button>
        {active ? (
          <Button asChild size="sm" variant="ghost">
            <Link href={pathname}>Clear</Link>
          </Button>
        ) : null}
      </div>
    </form>
  );
}
