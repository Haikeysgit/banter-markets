// Who calls it right, ranked by profit. Only settled markets count: open ones aren't decided yet, and
// a voided market refunded everyone, so it is neither right nor wrong. A user who backed both sides of
// one market made one call, judged by whether it paid more than it cost.
//
// A circle is private, so its results stay in it: a circle's table counts its own markets and members,
// and the public table counts only public (Matchday) markets.
import { and, eq, gte, inArray, isNull, type SQL } from "drizzle-orm";

import type { Db } from "../db/client.js";
import { bets, circleMembers, markets, users } from "../db/schema.js";

export type CallerRow = { userId: string; handle: string; calls: number; correct: number; pnl: string };

type Call = { userId: string; handle: string; question: string; cost: bigint; paid: bigint };

/** One entry per user and market: what they put in, and what the winning side paid out. */
async function calls(db: Db, where: SQL[]): Promise<Call[]> {
  const rows = await db
    .select({ userId: bets.userId, handle: users.handle, marketId: bets.marketId, question: markets.question, status: markets.status, side: bets.side, amount: bets.amount, shares: bets.shares })
    .from(bets)
    .innerJoin(markets, eq(markets.id, bets.marketId))
    .innerJoin(users, eq(users.id, bets.userId))
    .where(and(inArray(markets.status, ["resolved_yes", "resolved_no"]), ...where));
  const out = new Map<string, Call>();
  for (const r of rows) {
    const key = `${r.userId}:${r.marketId}`;
    const c = out.get(key) ?? { userId: r.userId, handle: r.handle, question: r.question, cost: 0n, paid: 0n };
    c.cost += r.amount;
    if (r.status === `resolved_${r.side}`) c.paid += r.shares;
    out.set(key, c);
  }
  return [...out.values()];
}

/** `circleId` is required so nobody mixes the two up: a circle's own table, or null for the public one. */
export async function leaderboard(db: Db, opts: { circleId: string | null; since?: Date; limit?: number }): Promise<CallerRow[]> {
  const where: SQL[] = opts.circleId
    ? [eq(markets.circleId, opts.circleId), inArray(bets.userId, db.select({ id: circleMembers.userId }).from(circleMembers).where(eq(circleMembers.circleId, opts.circleId)))]
    : [isNull(markets.circleId)];
  if (opts.since) where.push(gte(markets.closeAt, opts.since));
  const byUser = new Map<string, { userId: string; handle: string; calls: number; correct: number; pnl: bigint }>();
  for (const c of await calls(db, where)) {
    const u = byUser.get(c.userId) ?? { userId: c.userId, handle: c.handle, calls: 0, correct: 0, pnl: 0n };
    u.calls++;
    if (c.paid > c.cost) u.correct++;
    u.pnl += c.paid - c.cost;
    byUser.set(c.userId, u);
  }
  return [...byUser.values()]
    .sort((a, b) => (b.pnl > a.pnl ? 1 : b.pnl < a.pnl ? -1 : b.correct - a.correct || a.handle.localeCompare(b.handle)))
    .slice(0, opts.limit ?? 100)
    .map((u) => ({ ...u, pnl: u.pnl.toString() }));
}

/** The user's own record across everything they bet on, for their eyes only. */
export async function myRecord(db: Db, userId: string): Promise<{ calls: number; correct: number; pnl: string; best: { question: string; pnl: string } | null }> {
  const mine = await calls(db, [eq(bets.userId, userId)]);
  const profit = (c: Call) => c.paid - c.cost;
  const best = mine.reduce<Call | undefined>((b, c) => (profit(c) > 0n && (!b || profit(c) > profit(b)) ? c : b), undefined);
  return {
    calls: mine.length,
    correct: mine.filter((c) => profit(c) > 0n).length,
    pnl: mine.reduce((t, c) => t + profit(c), 0n).toString(),
    best: best ? { question: best.question, pnl: profit(best).toString() } : null,
  };
}
