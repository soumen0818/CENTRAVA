// Exceptions (P5-T11): read them, move them through their statuses, add notes. Every change is a
// trail row in the same transaction; a status change is also audited, and closing sends
// `exception.resolved`. Closing is final: a repeat of the problem opens a new exception (the
// dedupe key only covers open and investigating ones).
import { newUuid, parsePublicId, toPublicId, type Uuid } from "@centrava/core";
import {
  type AppDatabase,
  appendExceptionEvent,
  type ExceptionEventRecord,
  type ExceptionRecord,
  type ExceptionStatus,
  exceptionSubject,
  findException,
  insertEvent,
  listExceptions,
  loadExceptionTrails,
  OUTBOX_API_VERSION,
  setExceptionStatus,
  type Tx,
} from "@centrava/db";
import {
  DEFAULT_PAGE_SIZE,
  type getException,
  type listExceptions as listRoute,
  type RouteInput,
  type RouteOutput,
  type updateException,
} from "@centrava/schemas";
import { Inject, Injectable } from "@nestjs/common";
import { AuditService, type RequestOrigin } from "../audit/audit.service.js";
import type { Principal } from "../auth/principal.js";
import { APP_DATABASE } from "../database/database.module.js";
import { ApiError } from "../http/api-error.js";

export type ExceptionResponse = RouteOutput<typeof getException>;

const CLOSED: ReadonlySet<ExceptionStatus> = new Set(["resolved", "dismissed"]);

const notFound = () => new ApiError("resource_not_found", "No exception with this ID.");

function actorId(type: "system" | "user" | "api_key", id: string | null): string | null {
  if (id === null) return null;
  return toPublicId(type === "api_key" ? "key" : "usr", id as Uuid);
}

function toTrailEntry(event: ExceptionEventRecord) {
  return {
    action: event.action,
    status: event.status,
    note: event.note,
    actor: { type: event.actorType, id: actorId(event.actorType, event.actorId) },
    created_at: event.createdAt.toISOString(),
  };
}

/** The API object; with `trail` only when it was asked for (webhook snapshots never carry it). */
export function toExceptionResponse(exception: ExceptionRecord, trail?: ExceptionEventRecord[]): ExceptionResponse {
  return {
    id: toPublicId("exc", exception.id as Uuid),
    object: "exception",
    environment: exception.environment,
    type: exception.type,
    severity: exception.severity,
    status: exception.status,
    title: exception.title,
    subject:
      exception.subjectType === null || exception.subjectId === null
        ? null
        : exceptionSubject(exception.subjectType, exception.subjectId),
    details: exception.details,
    opened_at: exception.openedAt.toISOString(),
    resolved_at: exception.resolvedAt?.toISOString() ?? null,
    resolution_note: exception.resolutionNote,
    ...(trail === undefined ? {} : { trail: trail.map(toTrailEntry) }),
  };
}

type Expand = readonly "trail"[] | undefined;

async function present(tx: Tx, exceptions: ExceptionRecord[], expand: Expand): Promise<ExceptionResponse[]> {
  if (expand?.includes("trail") !== true) return exceptions.map((exception) => toExceptionResponse(exception));
  const trails = await loadExceptionTrails(
    tx,
    exceptions.map((exception) => exception.id),
  );
  return exceptions.map((exception) => toExceptionResponse(exception, trails.get(exception.id) ?? []));
}

const optionalId = <P extends "exc" | "dep" | "out">(prefix: P, id: string | undefined) =>
  id === undefined ? undefined : parsePublicId(prefix, id);

@Injectable()
export class ExceptionsService {
  constructor(
    @Inject(APP_DATABASE) private readonly database: AppDatabase,
    private readonly audit: AuditService,
  ) {}

  async list(
    principal: Principal,
    query: RouteInput<typeof listRoute>["query"],
  ): Promise<RouteOutput<typeof listRoute>> {
    const deposit = optionalId("dep", query.deposit);
    const outflow = optionalId("out", query.outflow);
    // An exception has one subject: asking for two matches nothing.
    if (deposit !== undefined && outflow !== undefined) {
      return { object: "list", data: [], has_more: false, next_cursor: null };
    }
    const subject =
      deposit !== undefined
        ? { type: "deposit" as const, id: deposit }
        : outflow !== undefined
          ? { type: "outflow" as const, id: outflow }
          : undefined;
    const { data, hasMore } = await this.database.tenantTx(principal, async (tx) => {
      const page = await listExceptions(tx, {
        limit: query.limit ?? DEFAULT_PAGE_SIZE,
        startingAfter: optionalId("exc", query.starting_after),
        statuses: query.status,
        type: query.type,
        severity: query.severity,
        subject,
        openedGte: query["opened[gte]"],
        openedLt: query["opened[lt]"],
      });
      return { data: await present(tx, page.exceptions, query["expand[]"]), hasMore: page.hasMore };
    });
    return { object: "list", data, has_more: hasMore, next_cursor: hasMore ? (data.at(-1)?.id ?? null) : null };
  }

  async get(principal: Principal, id: string, expand: Expand): Promise<ExceptionResponse> {
    const found = await this.database.tenantTx(principal, async (tx) => {
      const exception = await findException(tx, id);
      return exception === undefined ? undefined : (await present(tx, [exception], expand))[0];
    });
    if (found === undefined) throw notFound();
    return found;
  }

  async update(
    principal: Principal,
    id: string,
    input: Pick<RouteInput<typeof updateException>, "body" | "query">,
    origin: RequestOrigin,
  ): Promise<ExceptionResponse> {
    const { status, note } = input.body;
    const actor =
      principal.actor.type === "user"
        ? { actorType: "user" as const, actorId: principal.actor.userId }
        : { actorType: "api_key" as const, actorId: principal.actor.apiKeyId };
    const trailRow = { orgId: principal.orgId, environment: principal.environment, exceptionId: id, ...actor };

    const result = await this.database.tenantTx(principal, async (tx) => {
      // Locked, so two people closing at once cannot both pass the checks below.
      let exception = await findException(tx, id, { lock: true });
      if (exception === undefined) return undefined;
      const changes = status !== undefined && status !== exception.status;
      if (changes && CLOSED.has(exception.status)) {
        throw new ApiError(
          "exception_closed",
          `This exception is ${exception.status}, which is final. You can still add a note.`,
        );
      }

      if (changes) {
        const from = exception.status;
        const after = await setExceptionStatus(tx, id, { status, actorId: actor.actorId, note: note ?? null });
        if (after === undefined) throw new Error(`exception ${id} disappeared while locked`);
        exception = after;
        await appendExceptionEvent(tx, { ...trailRow, action: "status_changed", status, note: note ?? null });
        await this.audit.record(tx, principal, origin, {
          action: "exception.status_changed",
          target: { type: "exception", id },
          metadata: { type: exception.type, from, to: status },
        });
        if (CLOSED.has(status)) {
          await insertEvent(tx, {
            id: newUuid(),
            orgId: principal.orgId,
            environment: principal.environment,
            type: "exception.resolved",
            eventKey: `exception.resolved:${id}`,
            apiVersion: OUTBOX_API_VERSION,
            object: toExceptionResponse(exception),
          });
        }
      } else if (note !== undefined) {
        await appendExceptionEvent(tx, { ...trailRow, action: "commented", status: null, note });
      }
      return (await present(tx, [exception], input.query["expand[]"]))[0];
    });
    if (result === undefined) throw notFound();
    return result;
  }
}
