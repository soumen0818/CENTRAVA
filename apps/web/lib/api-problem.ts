// Errors from the API as exceptions. The generated client returns `{ data, error }`; queries,
// mutations and server pages want a value or a thrown error with the stable `code`.

/** An error answer from the API (docs/api/errors.md). `message` is written for people. */
export class ApiProblem extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly requestId: string | null = null,
  ) {
    super(message);
    this.name = "ApiProblem";
  }
}

export async function unwrap<T>(
  result: Promise<{ data?: T | undefined; error?: unknown; response?: Response }>,
): Promise<T> {
  const { data, error, response } = await result;
  if (data !== undefined) return data;
  const status = response?.status ?? 502;
  const problem = (error ?? {}) as { code?: unknown; detail?: unknown; request_id?: unknown };
  const text = (value: unknown) => (typeof value === "string" ? value : null);
  throw new ApiProblem(
    status,
    text(problem.code) ?? "unknown",
    text(problem.detail) ?? `The API answered ${status}`,
    text(problem.request_id),
  );
}
