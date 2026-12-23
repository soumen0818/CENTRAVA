import type { Readiness } from "../metrics/indexer-monitor.js";

/** Injection token for what `/readyz` reports. Absent when the app runs without streams (HTTP-only tests). */
export const READINESS = Symbol("READINESS");

export interface ReadinessSource {
  readiness(): Readiness;
}
