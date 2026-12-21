// The evidence behind a result. Its sha256 goes on-chain with the result, so anyone can check
// the stored record against the contract's `resolved` event.
import { createHash } from "node:crypto";

import type { SourceId } from "../football/leagues.js";
import type { Outcome } from "./rules.js";

export type Reading = { source: SourceId; providerId: string; outcome: Outcome; responseSha256: string };

export type Evidence = {
  outcome: "yes" | "no" | "void";
  providers: { source: SourceId; providerId: string; outcome: Outcome }[];
  fetchedAt: string;
  responseSha256s: Partial<Record<SourceId, string>>;
  /** sha256 of the canonical JSON of {providers, fetchedAt, responseSha256s}. */
  hash: string;
};

/** JSON with object keys sorted at every level, so equal data always hashes the same. */
export function canonicalJson(v: unknown): string {
  return JSON.stringify(sortKeys(v));
}

function sortKeys(v: unknown): unknown {
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "bigint") return v.toString();
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys((v as Record<string, unknown>)[k])]));
  }
  return v;
}

export const sha256Hex = (s: string) => createHash("sha256").update(s).digest("hex");

export function evidenceFor(outcome: Evidence["outcome"], readings: Reading[], fetchedAt: Date): Evidence {
  const sorted = [...readings].sort((a, b) => a.source.localeCompare(b.source));
  const providers = sorted.map(({ source, providerId, outcome: o }) => ({ source, providerId, outcome: o }));
  const responseSha256s = Object.fromEntries(sorted.map((r) => [r.source, r.responseSha256]));
  const at = fetchedAt.toISOString();
  const hash = sha256Hex(canonicalJson({ providers, fetchedAt: at, responseSha256s }));
  return { outcome, providers, fetchedAt: at, responseSha256s, hash };
}
