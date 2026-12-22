import type { MarketCard } from "./api";

export type MyOutcome = { kind: "won" | "lost" | "refunded"; outcome: "yes" | "no" | "void"; staked: bigint; got: bigint; net: bigint };

/** What a settled market meant for the viewer, or undefined while it's open or if they weren't in it. */
export function outcomeFor(m: MarketCard): MyOutcome | undefined {
  const outcome = m.status === "resolved_yes" ? "yes" : m.status === "resolved_no" ? "no" : m.status === "void" ? "void" : undefined;
  const staked = BigInt(m.mine.yes.paidIn) + BigInt(m.mine.no.paidIn);
  if (!outcome || staked === 0n) return undefined;
  const got = outcome === "void" ? staked : BigInt(m.mine[outcome].payout);
  return { kind: outcome === "void" ? "refunded" : got > staked ? "won" : "lost", outcome, staked, got, net: got - staked };
}
