// Opening exceptions (data-model.md §4.7) from the indexer and the processor. One helper, so every
// caller gets the same dedupe behaviour: reporting a problem that already has an open (or
// investigating) exception with the same dedupe key updates that exception's details instead of
// opening another one, and only a newly opened exception gets an 'opened' trail row.
import { newUuid } from "@centrava/core";
import { sql } from "drizzle-orm";
import { exceptionEvents, exceptions } from "./schema/index.js";
import type { Environment, Tx } from "./tenant.js";

export type ExceptionType = (typeof exceptions.type.enumValues)[number];
export type ExceptionSeverity = (typeof exceptions.severity.enumValues)[number];

export interface ExceptionToOpen {
  readonly orgId: string;
  readonly environment: Environment;
  readonly type: ExceptionType;
  readonly severity: ExceptionSeverity;
  /** One line for people. Never secrets. */
  readonly title: string;
  /** Evidence (IDs, ledgers, amounts as strings). Never secrets. */
  readonly details: Readonly<Record<string, unknown>>;
  /** Repeats with the same key update one open exception (at most 255 characters). */
  readonly dedupeKey: string;
  /** What the exception is about, e.g. `{ type: "deposit", id }`. */
  readonly subject?: { readonly type: string; readonly id: string };
}

export interface OpenedException {
  readonly id: string;
  /** False when an open exception with the same dedupe key was updated instead. */
  readonly inserted: boolean;
}

/** Opens an exception inside the caller's transaction (see the file comment for dedupe). */
export async function openException(tx: Tx, exception: ExceptionToOpen): Promise<OpenedException> {
  const [row] = await tx
    .insert(exceptions)
    .values({
      id: newUuid(),
      orgId: exception.orgId,
      environment: exception.environment,
      type: exception.type,
      severity: exception.severity,
      subjectType: exception.subject?.type ?? null,
      subjectId: exception.subject?.id ?? null,
      title: exception.title,
      details: exception.details,
      dedupeKey: exception.dedupeKey,
    })
    .onConflictDoUpdate({
      target: [exceptions.orgId, exceptions.environment, exceptions.dedupeKey],
      targetWhere: sql`${exceptions.status} IN ('open', 'investigating')`,
      set: { details: exception.details },
    })
    // xmax is 0 for a freshly inserted row and non-zero for an updated one.
    .returning({ id: exceptions.id, inserted: sql<boolean>`(xmax = 0)` });
  if (row === undefined) throw new Error("exception upsert returned no row");
  if (row.inserted) {
    await tx.insert(exceptionEvents).values({
      id: newUuid(),
      orgId: exception.orgId,
      environment: exception.environment,
      exceptionId: row.id,
      actorType: "system",
      action: "opened",
    });
  }
  return { id: row.id, inserted: row.inserted };
}
