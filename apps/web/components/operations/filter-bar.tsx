"use client";

import { Alert, AlertDescription, Button, cn, Input, Label, Select } from "@centrava/ui/react";
import { ChevronDown, ListFilter } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { type FormEvent, type ReactNode, useId, useState } from "react";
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
  // Vaults and assets arrive after the page. The choice is kept here, so that new options change
  // neither it nor what was typed in the other fields.
  const [chosen, setChosen] = useState(value);
  let control: ReactNode;
  if (field.kind === "select") {
    // A value outside the list (say, an archived destination) stays selected instead of vanishing.
    const known = chosen === "" || field.options.some(([option]) => option === chosen);
    control = (
      <Select
        id={id}
        className="h-8"
        name={field.name}
        value={chosen}
        onChange={(event) => setChosen(event.target.value)}
      >
        <option value="">{field.none ?? "All"}</option>
        {known ? null : <option value={chosen}>{chosen}</option>}
        {field.options.map(([option, label]) => (
          <option key={option} value={option}>
            {label}
          </option>
        ))}
      </Select>
    );
  } else if (field.kind === "date") {
    control = <Input id={id} className="h-8" name={field.name} type="date" defaultValue={value} />;
  } else {
    control = (
      <Input
        id={id}
        className="h-8"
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
    <div className="flex min-w-0 flex-col gap-1 md:min-w-32 md:max-w-52 md:flex-1">
      <Label htmlFor={id} className="text-caption text-secondary">
        {field.label}
      </Label>
      {control}
    </div>
  );
}

const ROW = "grid grid-cols-2 items-end gap-x-2 gap-y-3 md:flex md:flex-wrap";

/** Filters as a form. Applying them changes the URL; the list follows the URL. */
export function FilterBar({ fields, moreFields = [], filters, shown = {}, resolve }: FilterBarProps) {
  const pathname = usePathname();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [onPhone, setOnPhone] = useState(false);
  const moreId = useId();
  const values: Record<string, string | undefined> = { ...filters.values, ...shown };
  const currentValue = (field: FilterField) => values[field.name] ?? "";
  const count = Object.keys(filters.values).length;
  const active = count + filters.invalid.length > 0;
  const [more, setMore] = useState(moreFields.some((field) => currentValue(field) !== ""));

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
      key={JSON.stringify(values)}
      method="post"
      onSubmit={onSubmit}
      // The browser cannot point at a wrong value in a field that is folded away.
      onInvalidCapture={() => setMore(true)}
      aria-label="Filters"
      className="flex flex-col gap-3"
    >
      {/* Six fields would push the list off a phone's screen: there, they open on request. */}
      <Button
        variant="secondary"
        size="sm"
        className="self-start md:hidden"
        aria-expanded={onPhone}
        onClick={() => setOnPhone(!onPhone)}
      >
        <ListFilter aria-hidden="true" />
        {count > 0 ? `Filters (${count})` : "Filters"}
      </Button>
      <div className={cn("flex-col gap-3 md:flex", onPhone ? "flex" : "hidden")}>
        <div className={ROW}>
          {fields.map((field) => (
            <Field key={field.name} field={field} value={currentValue(field)} />
          ))}
          <div className="col-span-2 flex items-center gap-1">
            <Button type="submit" size="sm" variant="secondary" disabled={busy}>
              {busy ? "Applying…" : "Apply filters"}
            </Button>
            {active ? (
              <Button asChild size="sm" variant="ghost">
                <Link href={pathname}>Clear</Link>
              </Button>
            ) : null}
            {moreFields.length > 0 ? (
              <Button
                size="sm"
                variant="ghost"
                aria-expanded={more}
                aria-controls={moreId}
                onClick={() => setMore(!more)}
              >
                More filters
                <ChevronDown aria-hidden="true" className={cn("transition-transform", more && "rotate-180")} />
              </Button>
            ) : null}
          </div>
        </div>
        {/* Hidden fields still count: what they hold is part of the filter. */}
        {moreFields.length > 0 ? (
          <div id={moreId} className={more ? ROW : "hidden"}>
            {moreFields.map((field) => (
              <Field key={field.name} field={field} value={currentValue(field)} />
            ))}
          </div>
        ) : null}
      </div>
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
    </form>
  );
}
