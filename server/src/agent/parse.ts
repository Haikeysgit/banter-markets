// Read a chat message: the LLM when one is available, otherwise the rule-based parser.
import type { ParseCtx, ParseResult, ParsedClaim } from "./claim.js";
import { fallbackParse, matchNamedIn } from "./fallback.js";
import type { LlmChain } from "./llm.js";

export type ParseAnswer = ParseResult extends infer R ? (R extends { claim: ParsedClaim } ? R & { edit?: boolean; lost?: string } : R) : never;

/** "Over 2.5 goals in the Arsenal game" is about goals, so the reader can leave out whose game. */
function withMatch(got: ParseAnswer, text: string): ParseAnswer {
  if (!got || !("claim" in got) || got.claim.kind === "season" || got.claim.team || got.claim.opponent || got.claim.player) return got;
  return { ...got, claim: { ...got.claim, ...matchNamedIn(text) } };
}

export async function parseClaim(text: string, ctx: ParseCtx, llm?: LlmChain, current?: ParsedClaim): Promise<ParseAnswer> {
  if (llm?.available()) {
    const got = await llm.parse(text, ctx, current);
    // "Not a claim" from the LLM still gets the strict rule patterns as a second look.
    if (got === null) return fallbackParse(text);
    if (got !== undefined) return withMatch(got as ParseAnswer, text);
  }
  return fallbackParse(text);
}
