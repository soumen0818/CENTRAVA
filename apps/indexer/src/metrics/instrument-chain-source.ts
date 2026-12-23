// Times every Stellar RPC call the indexer makes (centrava_rpc_request_duration_seconds). The
// time includes the source's own retries and fallbacks: it is what the indexer waited.
import type { ChainSource } from "@centrava/stellar";
import type { RpcMethod } from "./indexer-metrics.js";

export type ObserveRpc = (method: RpcMethod, seconds: number, outcome: "ok" | "error") => void;

export function instrumentChainSource(source: ChainSource, observe: ObserveRpc): ChainSource {
  async function timed<T>(method: RpcMethod, call: () => Promise<T>): Promise<T> {
    const started = performance.now();
    try {
      const result = await call();
      observe(method, (performance.now() - started) / 1000, "ok");
      return result;
    } catch (error) {
      observe(method, (performance.now() - started) / 1000, "error");
      throw error;
    }
  }
  return {
    network: source.network,
    health: () => timed("getHealth", () => source.health()),
    fetchEvents: (request) => timed("getEvents", () => source.fetchEvents(request)),
  };
}
