// The events Centrava sends to webhooks and keeps in the event log, typed by `type`.
import type { Deposit, Event, Exception, Outflow, ReconciliationRun, WebhookPing } from "./generated/types.gen.js";

type Of<Type extends Event["type"], Resource> = Omit<Event, "type" | "data"> & {
  type: Type;
  /** The object as it was when the event happened. Fetch it again before anything irreversible. */
  data: { object: Resource };
};

/** In events these are always IDs, never the expanded objects. */
export type DepositSnapshot = Omit<Deposit, "customer" | "journal_entry" | "evidence"> & {
  customer: string | null;
  journal_entry: string | null;
};
export type OutflowSnapshot = Omit<Outflow, "journal_entry" | "evidence"> & { journal_entry: string | null };
export type ExceptionSnapshot = Omit<Exception, "trail">;

/** An entry of the event log. `switch (event.type)` narrows `event.data.object`. */
export type CentravaEvent =
  | Of<"deposit.credited" | "deposit.unmatched", DepositSnapshot>
  | Of<"outflow.detected", OutflowSnapshot>
  | Of<"reconciliation.completed", ReconciliationRun>
  | Of<"exception.opened" | "exception.resolved", ExceptionSnapshot>;

/**
 * What a webhook endpoint receives: the events above, and test pings. Later API versions may add types,
 * so ignore those you do not know.
 */
export type WebhookEvent = CentravaEvent | WebhookPing;
