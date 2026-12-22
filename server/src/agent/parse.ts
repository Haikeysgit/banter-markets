// Read a chat message: the LLM when one is available, otherwise the rule-based parser.
import type { ParseCtx, ParseResult, ParsedClaim } from "./claim.js";
import { fallbackParse } from "./fallback.js";
import type { LlmChain } from "./llm.js";

export type ParseAnswer = ParseResult extends infer R ? (R extends { claim: ParsedClaim } ? R & { edit?: boolean; lost?: string } : R) : never;

export async function parseClaim(text: string, ctx: ParseCtx, llm?: LlmChain, current?: ParsedClaim): Promise<ParseAnswer> {
  if (llm?.available()) {
    const got = await llm.parse(text, ctx, current);
    // "Not a claim" from the LLM still gets the strict rule patterns as a second look.
    if (got === null) return fallbackParse(text);
    if (got !== undefined) return got as ParseAnswer;
  }
  return fallbackParse(text);
}
