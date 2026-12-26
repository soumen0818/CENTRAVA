// Reusable, fail-closed field validators for environment variables.
// Error messages never include the value: secrets must not reach logs or terminals.
import { z } from "zod";

/** Values that look like an unfilled template entry from `.env.example`. */
const PLACEHOLDER = /^(replace[-_]?(me|with)|change[-_]?me|todo|xxx+|placeholder|<.*>|\$\{.*\})/i;

/** True when a value is still a template placeholder (e.g. `replace-with-random-32-bytes`). */
export function isPlaceholder(value: string): boolean {
  return PLACEHOLDER.test(value.trim());
}

/** A secret: required, not a placeholder, at least `minLength` characters. */
export function secret(minLength = 32) {
  return z
    .string({ error: "is required" })
    .min(minLength, { error: `must be at least ${minLength} characters` })
    .refine((v) => !isPlaceholder(v), { error: "is still a placeholder; run `pnpm env:init` or set a real value" });
}

/** A TCP port number given as a string. */
export function port(defaultPort?: number) {
  const schema = z.coerce
    .number({ error: "must be a port number" })
    .int({ error: "must be an integer" })
    .min(1, { error: "must be between 1 and 65535" })
    .max(65_535, { error: "must be between 1 and 65535" });
  return defaultPort === undefined ? schema : schema.default(defaultPort);
}

/** An absolute http(s) URL. */
export function httpUrl() {
  return z.url({ protocol: /^https?$/, error: "must be an absolute http(s) URL" });
}

/** Plain http to another machine: anyone in between can read and change it. This machine is fine. */
export function isUnencrypted(url: string): boolean {
  const { protocol, hostname } = new URL(url);
  return protocol === "http:" && !/^(localhost|127(\.\d{1,3}){3}|\[::1\])$/.test(hostname);
}

/** A PostgreSQL connection URL. Credentials inside it are treated as secrets. */
export function postgresUrl() {
  return z
    .string({ error: "is required" })
    .refine((v) => /^postgres(ql)?:\/\/.+/.test(v), { error: "must be a postgres:// or postgresql:// URL" })
    .refine((v) => !isPlaceholder(v) && !v.includes("replace-with"), { error: "is still a placeholder" });
}

/** Strict boolean flag: only the literal strings "true" or "false" are accepted. */
export function flag(defaultValue: boolean) {
  return z
    .enum(["true", "false"], { error: 'must be "true" or "false"' })
    .default(defaultValue ? "true" : "false")
    .transform((v) => v === "true");
}

/** Comma-separated list of absolute http(s) URLs (at least one). */
export function httpUrlList() {
  return z
    .string({ error: "is required" })
    .transform((v) =>
      v
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0),
    )
    .pipe(z.array(httpUrl()).min(1, { error: "must contain at least one URL" }));
}

/** Optional value: an empty string counts as "not set". */
export function optional<T extends z.ZodType>(schema: T) {
  return z.preprocess((v) => (v === "" ? undefined : v), schema.optional());
}

export const nodeEnv = z.enum(["development", "test", "production"]).default("development");
export const logLevel = z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info");
