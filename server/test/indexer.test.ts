import { scValToNative, xdr } from "@stellar/stellar-sdk";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";

import { Indexer, type EventsRpc } from "../src/chain/indexer.js";
import { createDb, type Db } from "../src/db/client.js";
import { bets, circles, markets, payouts, users } from "../src/db/schema.js";
import { Hub, type StreamEvent } from "../src/stream/hub.js";
import fixture from "./fixtures/markets-events.json" with { type: "json" };

// Real events from the testnet e2e run (scripts/e2e-testnet.ts): market A takes a YES bet from
// ADA and a NO bet from TUNDE, resolves YES and pays out; market B voids and refunds.
const ADA = "CDLYDOUB36KJTKQ4E7YIZIIYQGJGVYD77FZAHC6BKCJPUV2SNS22BWKH";
const TUNDE = "CCQREETT7UHWERSX4ZXXTZH4T33ISL4V4TDULVD3UMXK4J4K5LXLZL2E";

const events = fixture.events.map((e) => ({
  ...e,
  topic: e.topic.map((t) => xdr.ScVal.fromXDR(t, "base64")),
  value: xdr.ScVal.fromXDR(e.value, "base64"),
}));
const marketAId = Buffer.from(scValToNative(events[0].topic[1]));

function fakeRpc(batch = events) {
  const calls: any[] = [];
  const rpc: EventsRpc = {
    async getEvents(req: any) {
      calls.push(req);
      return { events: req.cursor === fixture.cursor ? [] : batch, cursor: fixture.cursor, latestLedger: fixture.latestLedger } as any;
    },
    async getLatestLedger() {
      return { sequence: fixture.latestLedger } as any;
    },
  };
  return { rpc, calls };
}

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

async function world() {
  const made = await createDb({ memory: true });
  close = made.close;
  const db: Db = made.db;
  const [tunde, ada] = await db
    .insert(users)
    .values([
      { handle: "tunde", accountAddress: TUNDE, signerKind: "passkey" },
      { handle: "ada", accountAddress: ADA, signerKind: "passkey" },
    ])
    .returning();
  const [circle] = await db.insert(circles).values({ name: "Yaba Ballers", inviteCode: "abcdefghij", ownerId: tunde.id }).returning();
  const [market] = await db
    .insert(markets)
    .values({
      onchainId: marketAId,
      circleId: circle.id,
      question: "e2e market A",
      kind: "team_win",
      subject: {},
      ruleText: "rule",
      sourceMode: "dual",
      closeAt: new Date(),
      status: "open",
      liquidity: 10_000_000_000n,
      p0Bps: 5000,
      metaHash: Buffer.alloc(32),
    })
    .returning();
  const hub = new Hub("t");
  const seen: StreamEvent[] = [];
  hub.subscribe([`circle:${circle.id}`, "global"], undefined, (e) => seen.push(e));
  return { db, hub, seen, market, ada, tunde, circle };
}

describe("indexer", () => {
  it("indexer_inserts_each_bet_once", async () => {
    const w = await world();
    const { rpc } = fakeRpc();
    const ix = new Indexer({ db: w.db, hub: w.hub, rpc, contractId: fixture.markets, startLedger: 1 });
    await ix.pollOnce();
    // The same events arriving again (a retried page) add nothing.
    await new Indexer({ db: w.db, hub: w.hub, rpc: fakeRpc().rpc, contractId: fixture.markets, startLedger: 1, resetCursor: true }).pollOnce();
    const rows = await w.db.select().from(bets).where(eq(bets.marketId, w.market.id));
    expect(rows).toHaveLength(2);
    const ada = rows.find((r) => r.userId === w.ada.id)!;
    expect(ada).toMatchObject({ side: "yes", amount: 100_000_000n, shares: 199_009_900n, yesBpsAfter: 5050 });
    expect(ada.txHash).toBe(fixture.events[1].txHash);
  });

  it("indexer_publishes_odds_after_bet", async () => {
    const w = await world();
    await new Indexer({ db: w.db, hub: w.hub, rpc: fakeRpc().rpc, contractId: fixture.markets, startLedger: 1 }).pollOnce();
    const circleEvents = w.seen.filter((e) => e.channel === `circle:${w.circle.id}`);
    const odds = circleEvents.filter((e) => e.type === "odds").map((e) => (e.data as any).yesBps);
    expect(odds).toEqual([5050, 4949]);
    const bet = circleEvents.find((e) => e.type === "bet")!.data as any;
    expect(bet).toMatchObject({ marketId: w.market.id, handle: "ada", side: "yes", amount: "100000000", shares: "199009900" });
    const order = circleEvents.map((e) => e.type);
    expect(order.indexOf("bet")).toBeLessThan(order.indexOf("odds"));
  });

  it("indexer_resumes_from_cursor_after_restart", async () => {
    const w = await world();
    const first = fakeRpc();
    await new Indexer({ db: w.db, hub: w.hub, rpc: first.rpc, contractId: fixture.markets, startLedger: 123 }).pollOnce();
    expect(first.calls[0]).toMatchObject({ startLedger: 123 });
    const second = fakeRpc();
    await new Indexer({ db: w.db, hub: w.hub, rpc: second.rpc, contractId: fixture.markets, startLedger: 123 }).pollOnce();
    expect(second.calls[0].cursor).toBe(fixture.cursor);
    expect(second.calls[0].startLedger).toBeUndefined();
  });

  it("indexer_marks_market_resolved_and_records_payouts", async () => {
    const w = await world();
    const mine: StreamEvent[] = [];
    w.hub.subscribe(["global"], undefined, (e) => mine.push(e), { userId: w.ada.id });
    await new Indexer({ db: w.db, hub: w.hub, rpc: fakeRpc().rpc, contractId: fixture.markets, startLedger: 1 }).pollOnce();
    const [m] = await w.db.select().from(markets).where(eq(markets.id, w.market.id));
    expect(m.status).toBe("resolved_yes");
    expect(m.resolvedTx).toBe(fixture.events[3].txHash);
    const paid = await w.db.select().from(payouts).where(eq(payouts.marketId, w.market.id));
    // Three paid events for market A: Ada, Tunde ($0) and the house. Sum = all money in.
    expect(paid).toHaveLength(3);
    expect(paid.reduce((s, p) => s + p.amount, 0n)).toBe(10_300_000_000n);
    expect(paid.find((p) => p.address === ADA)).toMatchObject({ userId: w.ada.id, amount: 199_009_900n });
    expect(w.seen.some((e) => e.type === "resolved" && (e.data as any).outcome === "yes")).toBe(true);
    // Whoever was in it is told personally, on any screen: the result, then that they're settled up.
    expect(mine.map((e) => e.type)).toEqual(["result", "paid"]);
  });

  it("indexer_ignores_markets_the_app_did_not_create", async () => {
    const w = await world();
    await new Indexer({ db: w.db, hub: w.hub, rpc: fakeRpc().rpc, contractId: fixture.markets, startLedger: 1 }).pollOnce();
    const all = await w.db.select().from(bets);
    expect(all.every((b) => b.marketId === w.market.id)).toBe(true); // market B's bet skipped
  });
});
