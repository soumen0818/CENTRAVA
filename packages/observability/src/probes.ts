/** Probe and metrics endpoints are polled constantly; logs and traces of them would only add noise. */
const PROBE_PATHS = new Set(["/healthz", "/readyz", "/metrics"]);

export function isProbe(url: string | undefined): boolean {
  return PROBE_PATHS.has((url ?? "").split("?")[0] ?? "");
}
