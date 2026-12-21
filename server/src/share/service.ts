// Sharing a market (spec, "Share cards and receipts"): the creator turns on a public link; anyone
// with it sees the live card and can sign up and bet, but never reads the circle. After settlement
// the same link is the receipt. Only @handles appear, never display names.
import { and, eq, gt } from "drizzle-orm";
import { randomBytes } from "node:crypto";

import { HttpError } from "../accounts/service.js";
import { EXPLORER } from "../chain/network.js";
import type { Db } from "../db/client.js";
import { bets, markets, payouts, users } from "../db/schema.js";
import { card } from "../markets/service.js";

type User = typeof users.$inferSelect;
type Market = typeof markets.$inferSelect;

const B62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const SHARE_ID = /^[0-9A-Za-z]{22}$/;

/** 128 random bits in base62: 22 characters. */
export function newShareId(): string {
  let n = BigInt(`0x${randomBytes(16).toString("hex")}`);
  let out = "";
  for (let i = 0; i < 22; i++) {
    out = B62[Number(n % 62n)] + out;
    n /= 62n;
  }
  return out;
}

async function own(db: Db, user: User, id: string): Promise<Market> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new HttpError(404, "No such market.");
  const [m] = await db.select().from(markets).where(eq(markets.id, id));
  if (!m) throw new HttpError(404, "No such market.");
  if (m.creatorId !== user.id) throw new HttpError(403, "Only the person who made this market can share it.");
  if (m.status === "draft") throw new HttpError(409, "Create the market first, then share it.");
  return m;
}

export async function shareMarket(db: Db, user: User, id: string, origin: string) {
  const m = await own(db, user, id);
  let shareId = m.shareId;
  if (!shareId) {
    shareId = newShareId();
    await db.update(markets).set({ shareId }).where(eq(markets.id, m.id));
  }
  return { url: `${origin}/m/${shareId}` };
}

export async function unshareMarket(db: Db, user: User, id: string) {
  const m = await own(db, user, id);
  await db.update(markets).set({ shareId: null }).where(eq(markets.id, m.id));
}

export type Receipt = { outcome: "yes" | "no" | "void"; resolveTx: string | null; winners: { handle: string; paid: string; stake: string; tx: string }[] };

/** The public view of a shared market: the card without anyone's position, plus the receipt once settled. */
export async function sharedMarket(db: Db, shareId: string) {
  if (!SHARE_ID.test(shareId)) return undefined;
  const [m] = await db.select().from(markets).where(eq(markets.shareId, shareId));
  if (!m) return undefined;
  const { mine: _mine, ...pub } = await card(db, m, "");
  let receipt: Receipt | undefined;
  if (m.status === "resolved_yes" || m.status === "resolved_no" || m.status === "void") {
    // Payouts as the indexer recorded them from the chain's paid events; stakes from the bets.
    const paid = await db
      .select({ userId: payouts.userId, handle: users.handle, amount: payouts.amount, tx: payouts.txHash })
      .from(payouts)
      .innerJoin(users, eq(users.id, payouts.userId))
      .where(and(eq(payouts.marketId, m.id), gt(payouts.amount, 0n)));
    const stakes = await db.select({ userId: bets.userId, amount: bets.amount }).from(bets).where(eq(bets.marketId, m.id));
    const stakeOf = (u: string | null) => stakes.filter((s) => s.userId === u).reduce((t, s) => t + s.amount, 0n);
    receipt = {
      outcome: m.status === "void" ? "void" : m.status === "resolved_yes" ? "yes" : "no",
      resolveTx: m.resolvedTx ? EXPLORER + m.resolvedTx : null,
      winners: paid
        .sort((a, b) => (b.amount > a.amount ? 1 : -1))
        .map((p) => ({ handle: p.handle, paid: p.amount.toString(), stake: stakeOf(p.userId).toString(), tx: EXPLORER + p.tx })),
    };
  }
  return { market: pub, receipt };
}
