// Optional OpenTelemetry tracing: off unless an OTLP endpoint is configured. The SDK is loaded
// lazily, so services without tracing pay no startup cost. The API makes one span per request
// (request-tracing.ts); automatic instrumentations are added when they become useful.
export interface TracingConfig {
  serviceName: string;
  /** OTLP/HTTP base endpoint, e.g. http://localhost:4318. Undefined disables tracing. */
  otlpEndpoint: string | undefined;
}

export interface TracingHandle {
  shutdown: () => Promise<void>;
}

const disabled: TracingHandle = { shutdown: async () => {} };

export async function startTracing(config: TracingConfig): Promise<TracingHandle> {
  if (config.otlpEndpoint === undefined) return disabled;
  const [{ NodeSDK }, { OTLPTraceExporter }] = await Promise.all([
    import("@opentelemetry/sdk-node"),
    import("@opentelemetry/exporter-trace-otlp-http"),
  ]);
  const sdk = new NodeSDK({
    serviceName: config.serviceName,
    traceExporter: new OTLPTraceExporter({ url: `${config.otlpEndpoint.replace(/\/$/, "")}/v1/traces` }),
    instrumentations: [],
  });
  sdk.start();
  return { shutdown: () => sdk.shutdown() };
}
