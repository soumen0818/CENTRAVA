// `getEvents` filters for watched destinations (stellar-integration.md §5.2).
//
// One destination D needs five topic patterns, which is exactly the RPC's limit per filter:
//
//   ["transfer", *, D, **]   inbound transfer        ["burn", D, **]       sent to the issuer
//   ["transfer", D, **]      outbound transfer       ["clawback", D, **]   taken by the issuer
//   ["mint", D, **]          issuer → D
//
// No `contractIds`: events from contracts that are not allow-listed must be seen too, so they can
// be recorded and raise `unsupported_asset` (§4.2). One request takes up to 5 filters, so up to 5
// destinations.
import { DomainError } from "@centrava/core";
import { Address, nativeToScVal } from "@stellar/stellar-sdk";
import type { RawChainEvent } from "../events/decoded-event.js";
import { addressKind } from "../strkey/muxed-address.js";

/** An RPC event filter. Topic segments are base64 XDR, `*` (any one topic) or a trailing `**`. */
export interface EventFilter {
  readonly type?: "contract" | "system";
  readonly contractIds?: readonly string[];
  readonly topics?: readonly (readonly string[])[];
}

/** RPC limits (V17, re-checked V43). */
export const MAX_FILTERS_PER_REQUEST = 5;
export const MAX_TOPIC_PATTERNS_PER_FILTER = 5;
export const MAX_SEGMENTS_PER_PATTERN = 4;
export const MAX_CONTRACT_IDS_PER_FILTER = 5;

const symbolTopic = (name: string): string => nativeToScVal(name, { type: "symbol" }).toXdr("base64");

/**
 * The base64 XDR of a base address (C… or G…) as an event topic, exactly as stored in
 * `chain_events.topics_xdr`. Used for filters and to find a destination's stored events.
 */
export function addressTopic(destination: string): string {
  const kind = addressKind(destination);
  if (kind !== "contract" && kind !== "account") {
    throw new DomainError("validation_failed", "a destination is a base address (C… or G…)", {
      details: { field: "destination", reason: "invalid_destination" },
    });
  }
  return new Address(destination).toScVal().toXdr("base64");
}

/** The filter that returns every token movement into or out of `destination` (a C… or G… address). */
export function destinationFilter(destination: string): EventFilter {
  const d = addressTopic(destination);
  return {
    type: "contract",
    topics: [
      [symbolTopic("transfer"), "*", d, "**"],
      [symbolTopic("transfer"), d, "**"],
      [symbolTopic("mint"), d, "**"],
      [symbolTopic("burn"), d, "**"],
      [symbolTopic("clawback"), d, "**"],
    ],
  };
}

/** Splits destinations into groups that each fit one request (one filter per destination). */
export function groupDestinations(destinations: readonly string[], perRequest = MAX_FILTERS_PER_REQUEST): string[][] {
  if (!Number.isInteger(perRequest) || perRequest < 1 || perRequest > MAX_FILTERS_PER_REQUEST) {
    throw new RangeError(`perRequest must be from 1 to ${MAX_FILTERS_PER_REQUEST}`);
  }
  const unique = [...new Set(destinations)].sort();
  const groups: string[][] = [];
  for (let i = 0; i < unique.length; i += perRequest) groups.push(unique.slice(i, i + perRequest));
  return groups;
}

/** Why a set of filters cannot be sent, or null when it is within the RPC limits. */
export function filterProblem(filters: readonly EventFilter[]): string | null {
  if (!Array.isArray(filters) || filters.length === 0) return "at least one filter is required";
  if (filters.length > MAX_FILTERS_PER_REQUEST) return `at most ${MAX_FILTERS_PER_REQUEST} filters per request`;
  for (const filter of filters) {
    if (filter.contractIds !== undefined && filter.contractIds.length > MAX_CONTRACT_IDS_PER_FILTER) {
      return `at most ${MAX_CONTRACT_IDS_PER_FILTER} contract IDs per filter`;
    }
    const patterns = filter.topics ?? [];
    if (patterns.length > MAX_TOPIC_PATTERNS_PER_FILTER) {
      return `at most ${MAX_TOPIC_PATTERNS_PER_FILTER} topic patterns per filter`;
    }
    for (const pattern of patterns) {
      if (pattern.length === 0 || pattern.length > MAX_SEGMENTS_PER_PATTERN) {
        return `a topic pattern has 1 to ${MAX_SEGMENTS_PER_PATTERN} segments`;
      }
      if (pattern.slice(0, -1).includes("**")) return "`**` may only be the last segment";
    }
  }
  return null;
}

function patternMatches(pattern: readonly string[], topics: readonly string[]): boolean {
  for (let i = 0; i < pattern.length; i++) {
    const segment = pattern[i];
    if (segment === "**") return true; // the rest, including nothing
    const topic = topics[i];
    if (topic === undefined) return false;
    if (segment !== "*" && segment !== topic) return false;
  }
  return topics.length === pattern.length;
}

/** True when `event` matches `filter`, with the RPC's rules (XDR is canonical, so base64 compares). */
export function eventMatchesFilter(event: RawChainEvent, filter: EventFilter): boolean {
  if (filter.type !== undefined && filter.type !== event.type) return false;
  if (filter.contractIds !== undefined && !filter.contractIds.includes(event.contractId)) return false;
  const patterns = filter.topics ?? [];
  return patterns.length === 0 || patterns.some((p) => patternMatches(p, event.topicsXdr));
}
