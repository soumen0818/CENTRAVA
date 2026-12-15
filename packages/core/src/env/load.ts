// Parse process environment with a Zod schema; fail closed with a readable report.
import type { z } from "zod";

export interface EnvProblem {
  variable: string;
  message: string;
}

export class EnvValidationError extends Error {
  readonly problems: readonly EnvProblem[];

  constructor(serviceName: string, problems: readonly EnvProblem[]) {
    super(formatProblems(serviceName, problems));
    this.name = "EnvValidationError";
    this.problems = problems;
  }
}

function formatProblems(serviceName: string, problems: readonly EnvProblem[]): string {
  const lines = problems.map((p) => `  - ${p.variable}: ${p.message}`);
  return [
    `${serviceName}: invalid environment configuration (${problems.length} problem${problems.length === 1 ? "" : "s"}):`,
    ...lines,
    "See .env.example for every variable and run `pnpm env:init` to create a local .env.",
  ].join("\n");
}

type EnvSource = Readonly<Record<string, string | undefined>>;

/** Parse and validate. Throws EnvValidationError listing every problem (values are never shown). */
export function parseEnv<S extends z.ZodType>(
  serviceName: string,
  schema: S,
  source: EnvSource = process.env,
): z.output<S> {
  const result = schema.safeParse(source);
  if (result.success) return result.data;
  const problems = result.error.issues.map((issue) => ({
    variable: issue.path.length > 0 ? issue.path.map(String).join(".") : "(environment)",
    message: issue.message,
  }));
  throw new EnvValidationError(serviceName, problems);
}

export interface ExitHooks {
  exit: (code: number) => never;
  writeError: (message: string) => void;
}

const defaultHooks: ExitHooks = {
  exit: (code) => process.exit(code),
  writeError: (message) => {
    process.stderr.write(`${message}\n`);
  },
};

/** For process entry points: on invalid config, print the report and exit with code 1. */
export function loadEnvOrExit<S extends z.ZodType>(
  serviceName: string,
  schema: S,
  source: EnvSource = process.env,
  hooks: ExitHooks = defaultHooks,
): z.output<S> {
  try {
    return parseEnv(serviceName, schema, source);
  } catch (error) {
    if (error instanceof EnvValidationError) {
      hooks.writeError(error.message);
      return hooks.exit(1);
    }
    throw error;
  }
}
