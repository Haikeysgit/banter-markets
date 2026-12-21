// The demo friends bet, so a judge sees odds move, but like real friends (owner, 2026-12-21): only
// while someone is watching the demo circle, at most three friends per market, one bet at a time,
// a minute or so apart, and meaningful amounts ($100 to $400), never a stream of small bets.
import { xdr } from "@stellar/stellar-sdk";
import { and, eq, gt, inArray } from "drizzle-orm";

import { signAt } from "../chain/smartAccount.js";
import { bets, circles, markets, users } from "../db/schema.js";
import { DEMO_CIRCLE, friendKey, type DemoDeps } from "./seed.js";

const USD = 10_000_000n;
const GAP_MS = 45_000;
const PER_MARKET = 3;

export class DemoBettors {
  private lastBet = new Map<string, number>();
  private timer?: NodeJS.Timeout;

  constructor(private d: DemoDeps, private random: () => number = Math.random) {}

  /** One pass: at most one bet, and only for an audience. */
  async tick(): Promise<void> {
    const [c] = await this.d.db.select().from(circles).where(and(eq(circles.isDemo, true), eq(circles.name, DEMO_CIRCLE)));
    if (!c || this.d.hub.watchers(`circle:${c.id}`) === 0) return;
    const now = this.d.now().getTime();
    const friends = await this.d.db.select().from(users).where(eq(users.isDemo, true));
    if (!friends.length) return;
    const open = await this.d.db
      .select()
      .from(markets)
      .where(and(eq(markets.circleId, c.id), eq(markets.status, "open"), gt(markets.closeAt, new Date(now + 20_000))));
    for (const m of open) {
      if (now - (this.lastBet.get(m.id) ?? 0) < GAP_MS) continue;
      const already = await this.d.db.select({ userId: bets.userId }).from(bets).where(and(eq(bets.marketId, m.id), inArray(bets.userId, friends.map((f) => f.id))));
      if (already.length >= PER_MARKET) continue;
      const fresh = friends.filter((f) => !already.some((b) => b.userId === f.id));
      const friend = fresh[Math.floor(this.random() * fresh.length)];
      const side = this.random() < 0.55 ? "yes" : "no";
      const amount = (100n + 50n * BigInt(Math.floor(this.random() * 7))) * USD; // $100 to $400
      this.lastBet.set(m.id, now);
      try {
        const p = await this.d.chain.prepareBuy({ buyer: friend.accountAddress, onchainId: m.onchainId, side, amount, minShares: 0n });
        const entries = p.authEntries.map((e) => xdr.SorobanAuthorizationEntry.fromXDR(e, "base64"));
        const signed = signAt(entries, friend.accountAddress, friendKey(this.d.seed, friend.handle), p.expirationLedger).map((e) => e.toXDR("base64"));
        await this.d.chain.submitBuy(signed, p.invocation, { userId: friend.id, system: true });
      } catch (e) {
        (this.d.log ?? console.error)(`demo bet by ${friend.handle} failed`, e);
      }
      return; // one bet per pass keeps them spaced out
    }
  }

  start(everyMs = 15_000) {
    this.timer = setInterval(() => void this.tick().catch((e) => (this.d.log ?? console.error)("demo bettors failed", e)), everyMs);
  }

  stop() {
    clearInterval(this.timer);
  }
}
