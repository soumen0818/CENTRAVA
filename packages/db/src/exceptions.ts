// Opening exceptions (data-model.md §4.7) from the indexer and the processor. One helper, so every
// caller gets the same dedupe behaviour: reporting a problem that already has an open (or
// investigating) exception with the same dedupe key updates that exception's details instead of
// opening another one, and only a newly opened exception gets an 'opened' trail row.
import { newUuid, toPublicId, type Uuid } from "@centrava/core";
import { and, asc, desc, eq, gte, inArray, lt, type SQL, sql } from "drizzle-orm";
import { insertEvent, OUTBOX_API_VERSION } from "./events.js";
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
  readonly openedAt: Date;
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
    .returning({ id: exceptions.id, inserted: sql<boolean>`(xmax = 0)`, openedAt: exceptions.openedAt });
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
  return row;
}

/**
 * `exception.opened`, for a tenant's newly opened exception only (an update is not news). The
 * object is the API's Exception (webhooks.md §3), without the `trail` expansion. Call it in the
 * transaction that opened the exception.
 */
export async function announceException(tx: Tx, exception: OpenedException, opened: ExceptionToOpen): Promise<void> {
  if (!exception.inserted) return;
  await insertEvent(tx, {
    id: newUuid(),
    orgId: opened.orgId,
    environment: opened.environment,
    type: "exception.opened",
    // Exactly once per exception.
    eventKey: `exception.opened:${exception.id}`,
    apiVersion: OUTBOX_API_VERSION,
    object: {
      id: toPublicId("exc", exception.id as Uuid),
      object: "exception",
      environment: opened.environment,
      type: opened.type,
      severity: opened.severity,
      status: "open",
      title: opened.title,
      subject: opened.subject === undefined ? null : exceptionSubject(opened.subject.type, opened.subject.id),
      details: opened.details,
      opened_at: exception.openedAt.toISOString(),
      resolved_at: null,
      resolution_note: null,
    },
  });
}

/** What an exception can be about, and the public ID prefix of each (the API's `subject`). */
export const EXCEPTION_SUBJECT_PREFIXES = {
  deposit: "dep",
  outflow: "out",
  chain_event: "cev",
  webhook_endpoint: "we",
  destination: "dst",
} as const;
export type ExceptionSubjectType = keyof typeof EXCEPTION_SUBJECT_PREFIXES;

/** The public `{ type, id }` of a subject. A new subject type must be added to the map first. */
export function exceptionSubject(type: string, id: string): { type: ExceptionSubjectType; id: string } {
  if (!Object.hasOwn(EXCEPTION_SUBJECT_PREFIXES, type)) {
    throw new Error(`exception subject type ${type} has no public ID prefix`);
  }
  const known = type as ExceptionSubjectType;
  return { type: known, id: toPublicId(EXCEPTION_SUBJECT_PREFIXES[known], id as Uuid) };
}

// ---------------------------------------------------------------------------------------------
// The API side (P5-T11), inside `tenantTx` as centrava_app under row-level security. The API may
// change only the status and resolution columns, and append trail rows (migration 0009 grants).

export type ExceptionStatus = (typeof exceptions.status.enumValues)[number];
export type ExceptionAction = (typeof exceptionEvents.action.enumValues)[number];
type ActorType = (typeof exceptionEvents.actorType.enumValues)[number];

export interface ExceptionRecord {
  id: string;
  environment: Environment;
  type: ExceptionType;
  severity: ExceptionSeverity;
  status: ExceptionStatus;
  subjectType: string | null;
  subjectId: string | null;
  title: string;
  details: Record<string, unknown>;
  openedAt: Date;
  resolvedAt: Date | null;
  resolutionNote: string | null;
}

const EXCEPTION = {
  id: exceptions.id,
  environment: exceptions.environment,
  type: exceptions.type,
  severity: exceptions.severity,
  status: exceptions.status,
  subjectType: exceptions.subjectType,
  subjectId: exceptions.subjectId,
  title: exceptions.title,
  details: exceptions.details,
  openedAt: exceptions.openedAt,
  resolvedAt: exceptions.resolvedAt,
  resolutionNote: exceptions.resolutionNote,
};

export interface ExceptionFilters {
  limit: number;
  startingAfter?: string | undefined;
  statuses?: readonly ExceptionStatus[] | undefined;
  type?: ExceptionType | undefined;
  severity?: ExceptionSeverity | undefined;
  subject?: { type: ExceptionSubjectType; id: string } | undefined;
  openedGte?: Date | undefined;
  openedLt?: Date | undefined;
}

/** A page of the tenant's exceptions, newest first (keyset on the UUIDv7 ID). */
export async function listExceptions(
  tx: Tx,
  filters: ExceptionFilters,
): Promise<{ exceptions: ExceptionRecord[]; hasMore: boolean }> {
  const conditions: (SQL | undefined)[] = [
    filters.startingAfter === undefined ? undefined : lt(exceptions.id, filters.startingAfter),
    filters.statuses === undefined || filters.statuses.length === 0
      ? undefined
      : inArray(exceptions.status, [...filters.statuses]),
    filters.type === undefined ? undefined : eq(exceptions.type, filters.type),
    filters.severity === undefined ? undefined : eq(exceptions.severity, filters.severity),
    filters.subject === undefined
      ? undefined
      : and(eq(exceptions.subjectType, filters.subject.type), eq(exceptions.subjectId, filters.subject.id)),
    filters.openedGte === undefined ? undefined : gte(exceptions.openedAt, filters.openedGte),
    filters.openedLt === undefined ? undefined : lt(exceptions.openedAt, filters.openedLt),
  ];
  const rows = await tx
    .select(EXCEPTION)
    .from(exceptions)
    .where(and(...conditions))
    .orderBy(desc(exceptions.id))
    .limit(filters.limit + 1);
  return { exceptions: rows.slice(0, filters.limit), hasMore: rows.length > filters.limit };
}

/** One exception of the tenant; `lock` holds its row until the transaction ends. */
export async function findException(
  tx: Tx,
  id: string,
  options: { lock?: boolean } = {},
): Promise<ExceptionRecord | undefined> {
  const query = tx.select(EXCEPTION).from(exceptions).where(eq(exceptions.id, id)).limit(1);
  const [row] = options.lock === true ? await query.for("update") : await query;
  return row;
}

export interface ExceptionEventRecord {
  id: string;
  exceptionId: string;
  actorType: ActorType;
  actorId: string | null;
  action: ExceptionAction;
  status: ExceptionStatus | null;
  note: string | null;
  createdAt: Date;
}

/** The trails of these exceptions, oldest first, with one query. */
export async function loadExceptionTrails(tx: Tx, ids: string[]): Promise<Map<string, ExceptionEventRecord[]>> {
  const trails = new Map<string, ExceptionEventRecord[]>();
  if (ids.length === 0) return trails;
  const rows = await tx
    .select({
      id: exceptionEvents.id,
      exceptionId: exceptionEvents.exceptionId,
      actorType: exceptionEvents.actorType,
      actorId: exceptionEvents.actorId,
      action: exceptionEvents.action,
      status: exceptionEvents.status,
      note: exceptionEvents.note,
      createdAt: exceptionEvents.createdAt,
    })
    .from(exceptionEvents)
    .where(inArray(exceptionEvents.exceptionId, [...new Set(ids)]))
    .orderBy(asc(exceptionEvents.id));
  for (const row of rows) {
    const list = trails.get(row.exceptionId) ?? [];
    list.push(row);
    trails.set(row.exceptionId, list);
  }
  return trails;
}

/**
 * Sets the status. Closing (`resolved`, `dismissed`) records when, by whom and the note, as
 * `exceptions_resolution_check` requires. Returns the exception after the change.
 */
export async function setExceptionStatus(
  tx: Tx,
  id: string,
  change: { status: ExceptionStatus; actorId: string; note: string | null },
): Promise<ExceptionRecord | undefined> {
  const closing = change.status === "resolved" || change.status === "dismissed";
  const [row] = await tx
    .update(exceptions)
    .set(
      closing
        ? { status: change.status, resolvedAt: sql`now()`, resolvedBy: change.actorId, resolutionNote: change.note }
        : { status: change.status },
    )
    .where(eq(exceptions.id, id))
    .returning(EXCEPTION);
  return row;
}

/** Appends a row to an exception's trail. */
export async function appendExceptionEvent(
  tx: Tx,
  event: {
    orgId: string;
    environment: Environment;
    exceptionId: string;
    actorType: ActorType;
    actorId: string | null;
    action: ExceptionAction;
    status: ExceptionStatus | null;
    note: string | null;
  },
): Promise<void> {
  await tx.insert(exceptionEvents).values({ id: newUuid(), ...event });
}
