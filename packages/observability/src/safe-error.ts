// How an error is written to the logs. Drizzle puts the values of a failed query into the error's
// message, its stack and a `params` property, and PostgreSQL quotes the row in `detail`: with pino's own
// serializer a short database outage would write session and password-reset tokens to the logs.

/** What an error may add beside its message: names and codes, never data. */
const SAFE_PROPERTIES = [
  "code",
  "kind",
  "reason",
  "status",
  "statusCode",
  "errno",
  "syscall",
  "hostname",
  "address",
  "port",
  "severity",
  "schema",
  "table",
  "column",
  "constraint",
  "routine",
  "command",
  "responseCode",
] as const;

const EMAIL_ADDRESS = /[\w.+-]+@(?:[\w-]+\.)+[a-z]{2,}/gi;

/** More causes than this say nothing new; also ends a cause that points back to itself. */
const MAX_DEPTH = 5;

/** An error's message without query values and email addresses. */
export function safeErrorMessage(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const { query, params } = error as { query?: unknown; params?: unknown };
  const message = typeof query === "string" && params !== undefined ? `Failed query: ${query}` : error.message;
  return message.replaceAll(EMAIL_ADDRESS, "[email]");
}

/** Serializer for `err` in log lines. */
export function safeError(value: unknown, depth = 0): unknown {
  const error = originalError(value);
  if (error === undefined) return value;
  const message = safeErrorMessage(error);
  const safe: Record<string, unknown> = { type: error.name, message, stack: safeStack(error, message) };
  for (const name of SAFE_PROPERTIES) {
    const property = (error as unknown as Record<string, unknown>)[name];
    if (typeof property === "string" || typeof property === "number") safe[name] = property;
  }
  if (depth < MAX_DEPTH) {
    if (error.cause instanceof Error) safe["cause"] = safeError(error.cause, depth + 1);
    if (error instanceof AggregateError) safe["errors"] = error.errors.map((one) => safeError(one, depth + 1));
  }
  return safe;
}

/** pino-http runs pino's serializer first and keeps the error itself in `raw`. */
function originalError(value: unknown): Error | undefined {
  if (value instanceof Error) return value;
  const raw = (value as { raw?: unknown } | null | undefined)?.raw;
  return raw instanceof Error ? raw : undefined;
}

/** The stack begins with the message as it was when the error was made. */
function safeStack(error: Error, message: string): string {
  const stack = error.stack ?? "";
  const at = error.message === "" ? -1 : stack.indexOf(error.message);
  if (at !== -1) return stack.slice(0, at) + message + stack.slice(at + error.message.length);
  // The message was changed later, so where it ends in the stack is unknown: keep only the call sites.
  const frames = stack.split("\n").filter((line) => /^ {4}at .*:\d+:\d+\)?$/.test(line));
  return [`${error.name}: ${message}`, ...frames].join("\n");
}
