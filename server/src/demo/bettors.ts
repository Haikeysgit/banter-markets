// The demo friends bet, so a judge sees odds move, but like real friends (owner, 2026-12-21): only
// while someone is watching the demo circle, at most three friends per market, one bet at a time,
// a minute or so apart, and meaningful amounts ($100 to $400), never a stream of small bets. A
// replay gets one friend on each side straight away, so somebody always wins and gets paid.
import { xdr } from "@stellar/stellar-sdk";
import { and, eq, gt } from "drizzle-orm";

import { signAt } from "../chain/smartAccount.js";
import { bets, circles, markets, users } from "../db/schema.js";
import { DEMO_CIRCLE, friendKey, type DemoDeps } from "./seed.js";

const USD = 10_000_000n;
const GAP_MS = 45_000;
const PER_MARKET = 3;

export class DemoBettors {
  private lastBet = new Map<string, number>();
  /** Bets just sent, before the indexer has written them down. */
  private sent = new Map<string, { userId: string; side: "yes" | "no" }[]>();
  private busy = false;
  private timer?: NodeJS.Timeout;

  constructor(private d: DemoDeps, private random: () => number = Math.random) {}

  /** One pass: at most one bet, and only for an audience. */
  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.pass();
    } finally {
      this.busy = false;
    }
  }

  private async pass(): Promise<void> {
    const [c] = await this.d.db.select().from(circles).where(and(eq(circles.isDemo, true), eq(circles.name, DEMO_CIRCLE)));
    if (!c || this.d.hub.watchers(`circle:${c.id}`) === 0) return;
    const now = this.d.now().getTime();
    const friends = await this.d.db.select().from(users).where(eq(users.isDemo, true));
    if (!friends.length) return;
    const open = await this.d.db
      .select()
      .from(markets)
      .where(and(eq(markets.circleId, c.id), eq(markets.status, "open"), gt(markets.closeAt, new Date(now + 10_000))));
    const isReplay = (m: (typeof open)[number]) => (m.subject as { replay?: boolean }).replay === true;
    for (const m of open.sort((a, b) => Number(isReplay(b)) - Number(isReplay(a)))) {
      const replay = isReplay(m);
      if (!replay && (m.closeAt.getTime() < now + 20_000 || now - (this.lastBet.get(m.id) ?? 0) < GAP_MS)) continue;
      const all = [...(await this.d.db.select({ userId: bets.userId, side: bets.side }).from(bets).where(eq(bets.marketId, m.id))), ...(this.sent.get(m.id) ?? [])];
      const already = all.filter((b) => friends.some((f) => f.id === b.userId));
      if (new Set(already.map((b) => b.userId)).size >= PER_MARKET) continue;
      // A replay gets one friend on each side, so both are covered whatever the judge picks.
      const taken = new Set(already.map((b) => b.side));
      if (replay && taken.size === 2) continue;
      const fresh = friends.filter((f) => !already.some((b) => b.userId === f.id));
      const friend = fresh[Math.floor(this.random() * fresh.length)];
      // Otherwise friends bet like the odds say people should: few back a long shot.
      const side = replay && taken.size === 1 ? (taken.has("yes") ? "no" : "yes") : this.random() * 10_000 < (await this.d.chain.priceBps(m.onchainId)).yes ? "yes" : "no";
      const amount = (100n + 50n * BigInt(Math.floor(this.random() * 7))) * USD; // $100 to $400
      this.lastBet.set(m.id, now);
      try {
        const p = await this.d.chain.prepareBuy({ buyer: friend.accountAddress, onchainId: m.onchainId, side, amount, minShares: 0n });
        const entries = p.authEntries.map((e) => xdr.SorobanAuthorizationEntry.fromXDR(e, "base64"));
        const signed = signAt(entries, friend.accountAddress, friendKey(this.d.seed, friend.handle), p.expirationLedger).map((e) => e.toXDR("base64"));
        await this.d.chain.submitBuy(signed, p.invocation, { userId: friend.id, account: friend.accountAddress, system: true });
        this.sent.set(m.id, [...(this.sent.get(m.id) ?? []), { userId: friend.id, side }]);
      } catch (e) {
        (this.d.log ?? console.error)(`demo bet by ${friend.handle} failed`, e);
      }
      return; // one bet per pass keeps them spaced out
    }
  }

  start(everyMs = 4_000) {
    this.timer = setInterval(() => void this.tick().catch((e) => (this.d.log ?? console.error)("demo bettors failed", e)), everyMs);
  }

  stop() {
    clearInterval(this.timer);
  }
}
