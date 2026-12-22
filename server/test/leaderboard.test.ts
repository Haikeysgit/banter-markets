import { eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";

import { createDb, type Db } from "../src/db/client.js";
import { bets, circleMembers, circles, markets, users } from "../src/db/schema.js";
import { leaderboard, myRecord } from "../src/markets/leaderboard.js";

const USD = 10_000_000n;

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

async function setup() {
  const made = await createDb({ memory: true });
  close = made.close;
  const db = made.db;
  const mk = (handle: string) => db.insert(users).values({ handle, accountAddress: `C${handle.toUpperCase().padEnd(55, "A")}`, signerKind: "passkey" }).returning().then((r) => r[0]);
  const [ada, tunde, kemi] = [await mk("ada"), await mk("tunde"), await mk("kemi")];
  const [circle] = await db.insert(circles).values({ name: "Yaba Ballers", inviteCode: "YABA01", ownerId: ada.id }).returning();
  await db.insert(circleMembers).values([ada, tunde, kemi].map((u) => ({ circleId: circle.id, userId: u.id })));
  return { db, ada, tunde, kemi, circle };
}

async function market(db: Db, status: "open" | "resolved_yes" | "resolved_no" | "void", circleId: string | null, closeAt = new Date("2026-12-20T15:00:00Z")) {
  const [m] = await db
    .insert(markets)
    .values({ onchainId: randomBytes(32), circleId, question: "q", kind: "team_win", subject: {}, ruleText: "r", sourceMode: "dual", closeAt, status, liquidity: 1000n * USD, p0Bps: 5000, metaHash: randomBytes(32) })
    .returning();
  return m;
}

const bet = (db: Db, marketId: string, userId: string, side: "yes" | "no", amount: bigint, shares: bigint) =>
  db.insert(bets).values({ marketId, userId, side, amount, shares, yesBpsAfter: 5000, txHash: randomBytes(16).toString("hex") });

describe("leaderboard", () => {
  it("leaderboard_counts_only_resolved_markets", async () => {
    const t = await setup();
    const won = await market(t.db, "resolved_yes", t.circle.id);
    const live = await market(t.db, "open", t.circle.id);
    await bet(t.db, won.id, t.ada.id, "yes", 10n * USD, 19n * USD); // called it: +$9
    await bet(t.db, won.id, t.tunde.id, "no", 20n * USD, 38n * USD); // wrong: −$20
    await bet(t.db, live.id, t.kemi.id, "yes", 50n * USD, 90n * USD); // not settled yet: not counted
    const rows = await leaderboard(t.db, { circleId: t.circle.id });
    expect(rows).toEqual([
      { userId: t.ada.id, handle: "ada", calls: 1, correct: 1, pnl: String(9n * USD) },
      { userId: t.tunde.id, handle: "tunde", calls: 1, correct: 0, pnl: String(-20n * USD) },
    ]);
  });

  it("void_markets_do_not_count_as_wrong", async () => {
    const t = await setup();
    const voided = await market(t.db, "void", t.circle.id);
    const lost = await market(t.db, "resolved_no", t.circle.id);
    await bet(t.db, voided.id, t.ada.id, "yes", 10n * USD, 19n * USD); // refunded: not a call
    await bet(t.db, lost.id, t.ada.id, "yes", 5n * USD, 9n * USD);
    expect(await leaderboard(t.db, { circleId: t.circle.id })).toEqual([{ userId: t.ada.id, handle: "ada", calls: 1, correct: 0, pnl: String(-5n * USD) }]);
  });

  it("both_sides_count_as_one_call_judged_by_profit", async () => {
    const t = await setup();
    const m = await market(t.db, "resolved_yes", t.circle.id);
    await bet(t.db, m.id, t.ada.id, "yes", 10n * USD, 19n * USD);
    await bet(t.db, m.id, t.ada.id, "no", 4n * USD, 7n * USD);
    expect(await leaderboard(t.db, { circleId: t.circle.id })).toEqual([{ userId: t.ada.id, handle: "ada", calls: 1, correct: 1, pnl: String(5n * USD) }]);
  });

  it("the_public_table_never_counts_bets_made_inside_a_circle", async () => {
    // Until 2026-12-22 the public table mixed them in: strangers could see how someone did among friends.
    const t = await setup();
    const inCircle = await market(t.db, "resolved_yes", t.circle.id);
    const open = await market(t.db, "resolved_yes", null);
    await bet(t.db, inCircle.id, t.ada.id, "yes", 10n * USD, 19n * USD);
    await bet(t.db, inCircle.id, t.tunde.id, "yes", 100n * USD, 190n * USD);
    await bet(t.db, open.id, t.tunde.id, "yes", 10n * USD, 12n * USD);
    expect(await leaderboard(t.db, { circleId: null })).toEqual([{ userId: t.tunde.id, handle: "tunde", calls: 1, correct: 1, pnl: String(2n * USD) }]);
    expect((await leaderboard(t.db, { circleId: t.circle.id })).map((r) => r.handle)).toEqual(["tunde", "ada"]);
  });

  it("someone_who_left_the_circle_leaves_its_table", async () => {
    const t = await setup();
    const m = await market(t.db, "resolved_yes", t.circle.id);
    await bet(t.db, m.id, t.ada.id, "yes", 10n * USD, 19n * USD);
    await bet(t.db, m.id, t.tunde.id, "yes", 10n * USD, 19n * USD);
    await t.db.delete(circleMembers).where(eq(circleMembers.userId, t.tunde.id));
    expect((await leaderboard(t.db, { circleId: t.circle.id })).map((r) => r.handle)).toEqual(["ada"]);
  });

  it("this_week_leaves_out_older_markets", async () => {
    const t = await setup();
    const now = await market(t.db, "resolved_yes", null, new Date("2026-12-20T15:00:00Z"));
    const old = await market(t.db, "resolved_yes", null, new Date("2026-12-01T15:00:00Z"));
    await bet(t.db, now.id, t.ada.id, "yes", 10n * USD, 19n * USD);
    await bet(t.db, old.id, t.tunde.id, "yes", 10n * USD, 30n * USD);
    expect((await leaderboard(t.db, { circleId: null, since: new Date("2026-12-14T00:00:00Z") })).map((r) => r.handle)).toEqual(["ada"]);
    expect((await leaderboard(t.db, { circleId: null })).map((r) => r.handle)).toEqual(["tunde", "ada"]); // by profit
  });
});

describe("my own record", () => {
  it("counts_everything_i_bet_on_and_names_my_best_call", async () => {
    const t = await setup();
    const small = await market(t.db, "resolved_yes", t.circle.id);
    const big = await market(t.db, "resolved_no", null);
    const lost = await market(t.db, "resolved_yes", null);
    await t.db.update(markets).set({ question: "Will Chelsea win?" }).where(eq(markets.id, big.id));
    await bet(t.db, small.id, t.ada.id, "yes", 10n * USD, 19n * USD);
    await bet(t.db, big.id, t.ada.id, "no", 10n * USD, 50n * USD);
    await bet(t.db, lost.id, t.ada.id, "no", 30n * USD, 60n * USD);
    await bet(t.db, big.id, t.tunde.id, "no", 100n * USD, 500n * USD); // someone else's
    expect(await myRecord(t.db, t.ada.id)).toEqual({ calls: 3, correct: 2, pnl: String(19n * USD), best: { question: "Will Chelsea win?", pnl: String(40n * USD) } });
  });

  it("a_losing_record_has_no_best_call", async () => {
    const t = await setup();
    const m = await market(t.db, "resolved_no", null);
    await bet(t.db, m.id, t.ada.id, "yes", 10n * USD, 19n * USD);
    expect(await myRecord(t.db, t.ada.id)).toEqual({ calls: 1, correct: 0, pnl: String(-10n * USD), best: null });
    expect(await myRecord(t.db, t.kemi.id)).toEqual({ calls: 0, correct: 0, pnl: "0", best: null });
  });
});
