// Best callers, ranked by profit. Only settled markets count: open ones aren't decided yet, and a
// voided market refunded everyone, so it is neither right nor wrong. A user who backed both sides of
// one market made one call, judged by whether it paid more than it cost.
import { and, eq, gte, inArray } from "drizzle-orm";

import type { Db } from "../db/client.js";
import { bets, markets, users } from "../db/schema.js";

export type CallerRow = { userId: string; handle: string; calls: number; correct: number; pnl: string };

export async function leaderboard(db: Db, opts: { circleId?: string; since?: Date; limit?: number }): Promise<CallerRow[]> {
  const where = [inArray(markets.status, ["resolved_yes", "resolved_no"])];
  if (opts.circleId) where.push(eq(markets.circleId, opts.circleId));
  if (opts.since) where.push(gte(markets.closeAt, opts.since));
  const rows = await db
    .select({ userId: bets.userId, handle: users.handle, marketId: bets.marketId, status: markets.status, side: bets.side, amount: bets.amount, shares: bets.shares })
    .from(bets)
    .innerJoin(markets, eq(markets.id, bets.marketId))
    .innerJoin(users, eq(users.id, bets.userId))
    .where(and(...where));

  // Per user and market: what they paid in and what the winning side paid out.
  const positions = new Map<string, { userId: string; handle: string; cost: bigint; paid: bigint }>();
  for (const r of rows) {
    const key = `${r.userId}:${r.marketId}`;
    const p = positions.get(key) ?? { userId: r.userId, handle: r.handle, cost: 0n, paid: 0n };
    p.cost += r.amount;
    const won = (r.status === "resolved_yes" && r.side === "yes") || (r.status === "resolved_no" && r.side === "no");
    if (won) p.paid += r.shares;
    positions.set(key, p);
  }
  const byUser = new Map<string, { userId: string; handle: string; calls: number; correct: number; pnl: bigint }>();
  for (const p of positions.values()) {
    const u = byUser.get(p.userId) ?? { userId: p.userId, handle: p.handle, calls: 0, correct: 0, pnl: 0n };
    u.calls++;
    if (p.paid > p.cost) u.correct++;
    u.pnl += p.paid - p.cost;
    byUser.set(p.userId, u);
  }
  return [...byUser.values()]
    .sort((a, b) => (b.pnl > a.pnl ? 1 : b.pnl < a.pnl ? -1 : b.correct - a.correct || a.handle.localeCompare(b.handle)))
    .slice(0, opts.limit ?? 100)
    .map((u) => ({ ...u, pnl: u.pnl.toString() }));
}
