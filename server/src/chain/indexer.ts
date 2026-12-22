// Chain indexer: the only writer of `bets` and `payouts` (eng review). Polls getEvents for the
// markets contract from a stored cursor, so a restart resumes exactly where it stopped. Every
// write is idempotent (unique tx hash / event id), so replaying a page changes nothing.
import { Address, scValToNative, xdr, type rpc } from "@stellar/stellar-sdk";
import { eq } from "drizzle-orm";

import type { Db } from "../db/client.js";
import { bets, chainCursors, markets, payouts, users } from "../db/schema.js";
import type { Hub } from "../stream/hub.js";

export type EventsRpc = Pick<rpc.Server, "getEvents" | "getLatestLedger">;

type RawEvent = { id: string; ledger: number; txHash: string; topic: xdr.ScVal[]; value: xdr.ScVal };

const CURSOR = "markets-events";
const native = (v: xdr.ScVal) => scValToNative(v);
const enumName = (v: unknown) => String(Array.isArray(v) ? v[0] : v).toLowerCase();

export class Indexer {
  private timer?: NodeJS.Timeout;
  private backoffMs = 2_000;

  constructor(
    private deps: {
      db: Db;
      hub: Hub;
      rpc: EventsRpc;
      contractId: string;
      /** Ledger to start from when no cursor is stored (the deploy ledger). */
      startLedger: number | (() => Promise<number>);
      /** Tests only: ignore any stored cursor. */
      resetCursor?: boolean;
      log?: (msg: string, err?: unknown) => void;
    },
  ) {}

  /** Something of ours just landed: read it now instead of at the next poll. */
  kick() {
    if (this.polling) this.again = true;
    else if (this.timer) {
      clearTimeout(this.timer);
      void this.tick();
    }
  }

  start() {
    this.timer = setTimeout(() => void this.tick(), 0);
  }

  private polling = false;
  private again = false;

  private async tick() {
    this.polling = true;
    try {
      await this.pollOnce();
      this.backoffMs = 2_000;
    } catch (e) {
      // Rate limits and RPC hiccups: back off up to 30 s, never crash the server.
      this.backoffMs = Math.min(this.backoffMs * 2, 30_000);
      this.deps.log?.("indexer poll failed", e);
    }
    this.polling = false;
    const wait = this.again ? 0 : this.backoffMs;
    this.again = false;
    this.timer = setTimeout(() => void this.tick(), wait);
  }

  stop() {
    clearTimeout(this.timer);
  }

  /** Fetch and apply one page of events. */
  async pollOnce(): Promise<number> {
    const { db, rpc, contractId } = this.deps;
    const [stored] = this.deps.resetCursor ? [] : await db.select().from(chainCursors).where(eq(chainCursors.name, CURSOR));
    const filters = [{ type: "contract" as const, contractIds: [contractId] }];
    const { startLedger } = this.deps;
    const res: any = stored
      ? await rpc.getEvents({ cursor: stored.cursor, filters, limit: 100 } as any)
      : await rpc.getEvents({ startLedger: typeof startLedger === "number" ? startLedger : await startLedger(), filters, limit: 100 });
    for (const e of res.events as RawEvent[]) await this.apply(e);
    if (res.cursor) {
      await db
        .insert(chainCursors)
        .values({ name: CURSOR, cursor: res.cursor })
        .onConflictDoUpdate({ target: chainCursors.name, set: { cursor: res.cursor, updatedAt: new Date() } });
    }
    return res.events.length;
  }

  private async apply(e: RawEvent) {
    const { db, hub } = this.deps;
    const name = String(native(e.topic[0]));
    const onchainId = Buffer.from(native(e.topic[1]) as Uint8Array);
    const [market] = await db.select().from(markets).where(eq(markets.onchainId, onchainId));
    if (!market) return; // created outside the app (for example the e2e script)
    const channel = market.circleId ? `circle:${market.circleId}` : "global";
    const data = native(e.value) as Record<string, unknown>;

    if (name === "market_created") {
      if (!market.createdTx) await db.update(markets).set({ createdTx: e.txHash, status: market.status === "draft" ? "open" : market.status }).where(eq(markets.id, market.id));
      return;
    }

    if (name === "bet_placed") {
      const address = Address.fromScVal(e.topic[2]).toString();
      const [user] = await db.select().from(users).where(eq(users.accountAddress, address));
      const side = enumName(data.side) as "yes" | "no";
      const yesBps = Number(data.yes_bps_after);
      if (user) {
        const inserted = await db
          .insert(bets)
          .values({
            marketId: market.id,
            userId: user.id,
            side,
            amount: BigInt(data.amount as bigint),
            shares: BigInt(data.shares as bigint),
            yesBpsAfter: yesBps,
            txHash: e.txHash,
          })
          .onConflictDoNothing({ target: bets.txHash })
          .returning({ id: bets.id });
        if (!inserted.length) return; // already indexed: publish nothing twice
        hub.publish(channel, {
          type: "bet",
          data: { marketId: market.id, handle: user.handle, side, amount: String(data.amount), shares: String(data.shares), yesBps, txHash: e.txHash },
        });
      }
      hub.publish(channel, { type: "odds", data: { marketId: market.id, yesBps, noBps: 10_000 - yesBps } });
      return;
    }

    if (name === "resolved") {
      const outcome = enumName(data.outcome) as "yes" | "no" | "void";
      const status = outcome === "void" ? "void" : (`resolved_${outcome}` as const);
      if (market.status === status) return;
      await db.update(markets).set({ status, resolvedTx: e.txHash }).where(eq(markets.id, market.id));
      hub.publish(channel, { type: "resolved", data: { marketId: market.id, outcome, txHash: e.txHash } });
      // Everyone with money in it hears how it went, whichever screen they're on.
      for (const { userId } of await db.selectDistinct({ userId: bets.userId }).from(bets).where(eq(bets.marketId, market.id))) {
        hub.publish("global", { type: "result", data: { marketId: market.id }, to: userId });
      }
      return;
    }

    if (name === "paid") {
      const address = Address.fromScVal(e.topic[2]).toString();
      const [user] = await db.select({ id: users.id }).from(users).where(eq(users.accountAddress, address));
      await db
        .insert(payouts)
        .values({ eventId: e.id, marketId: market.id, userId: user?.id ?? null, address, amount: BigInt(data.amount as bigint), txHash: e.txHash })
        .onConflictDoNothing({ target: payouts.eventId });
      // Settled for them, win or lose, whichever screen they're on.
      if (user) hub.publish("global", { type: "paid", data: { marketId: market.id }, to: user.id });
    }
  }
}
