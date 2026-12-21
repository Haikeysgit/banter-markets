import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";

import { createDb, type Db } from "../src/db/client.js";
import { bets, circleMembers, circles, markets, users } from "../src/db/schema.js";
import { leaderboard } from "../src/markets/leaderboard.js";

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
    const rows = await leaderboard(t.db, {});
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
    expect(await leaderboard(t.db, {})).toEqual([{ userId: t.ada.id, handle: "ada", calls: 1, correct: 0, pnl: String(-5n * USD) }]);
  });

  it("both_sides_count_as_one_call_judged_by_profit", async () => {
    const t = await setup();
    const m = await market(t.db, "resolved_yes", t.circle.id);
    await bet(t.db, m.id, t.ada.id, "yes", 10n * USD, 19n * USD);
    await bet(t.db, m.id, t.ada.id, "no", 4n * USD, 7n * USD);
    expect(await leaderboard(t.db, {})).toEqual([{ userId: t.ada.id, handle: "ada", calls: 1, correct: 1, pnl: String(5n * USD) }]);
  });

  it("filters_by_circle_and_week", async () => {
    const t = await setup();
    const inCircle = await market(t.db, "resolved_yes", t.circle.id, new Date("2026-12-20T15:00:00Z"));
    const publicOld = await market(t.db, "resolved_yes", null, new Date("2026-12-01T15:00:00Z"));
    await bet(t.db, inCircle.id, t.ada.id, "yes", 10n * USD, 19n * USD);
    await bet(t.db, publicOld.id, t.tunde.id, "yes", 10n * USD, 30n * USD);
    expect((await leaderboard(t.db, { circleId: t.circle.id })).map((r) => r.handle)).toEqual(["ada"]);
    expect((await leaderboard(t.db, { since: new Date("2026-12-14T00:00:00Z") })).map((r) => r.handle)).toEqual(["ada"]);
    expect((await leaderboard(t.db, {})).map((r) => r.handle)).toEqual(["tunde", "ada"]); // by profit
  });
});
