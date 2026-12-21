// Settling season-long markets: as soon as the table makes the answer certain (closing betting
// first), at the end otherwise; a Champions League market closes at the final's kickoff once its
// side is in it, and settles NO the moment they're knocked out.
import { eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";

import { createDb, type Db } from "../src/db/client.js";
import { markets } from "../src/db/schema.js";
import type { SeasonSubject } from "../src/resolver/rules.js";
import { Resolver, type ResolverChain } from "../src/resolver/worker.js";
import { card } from "../src/markets/service.js";
import type { CupStatus, Fixturette, SeasonSpec, TableRow } from "../src/season/model.js";
import type { SeasonResolverSource } from "../src/season/resolve.js";

const HOUSE = "GBE3MF3N3HYENPEAEBRYK3DXUQUAV6WIMSW6EQZNQWVZ64W6GV6U435D";
const HOUR = 3_600_000;

function chain() {
  const calls = { resolve: [] as { outcome: string }[], setClose: [] as number[], payout: 0 };
  const c: ResolverChain = {
    resolve: async (_id, outcome) => (calls.resolve.push({ outcome }), "tx-r"),
    payout: async () => (calls.payout++, "tx-p"),
    setClose: async (_id, ts) => (calls.setClose.push(ts), "tx-c"),
  };
  return { c, calls };
}

const row = (teamKey: string, rank: number, played: number, points: number): TableRow => ({ teamKey, name: teamKey, rank, played, points, gf: 10, ga: 10 });

function source(s: { table?: TableRow[]; remaining?: Fixturette[]; cup?: CupStatus; final?: Date }) {
  const reads = { table: 0 };
  const src: SeasonResolverSource = {
    table: async () => (reads.table++, s.table ?? []),
    remaining: async () => s.remaining ?? [],
    cupStatus: async () => s.cup,
    finalKickoff: async () => s.final,
  };
  return { src, reads };
}

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

async function setup(src: SeasonResolverSource, now: Date) {
  const made = await createDb({ memory: true });
  close = made.close;
  const ch = chain();
  const clock = { now };
  const resolver = new Resolver({ db: made.db, chain: ch.c, providers: {}, houseAddress: HOUSE, now: () => clock.now, season: src, log: () => {} });
  return { db: made.db, ...ch, clock, resolver };
}

async function addSeason(db: Db, spec: SeasonSpec, closeAt: Date) {
  const subject: SeasonSubject = { season: { league: spec.league, year: 2026, label: "2026-27" }, spec };
  const [m] = await db
    .insert(markets)
    .values({ onchainId: randomBytes(32), question: "q", kind: "season", subject, ruleText: "r", sourceMode: "single", closeAt, status: "open", liquidity: 10n, p0Bps: 5000, metaHash: randomBytes(32) })
    .returning();
  return m;
}

const NOW = new Date("2027-04-20T12:00:00Z");
const SEASON_END = new Date("2027-05-30T15:00:00Z");
const title = (teamKey: string): SeasonSpec => ({ kind: "season", league: "eng.1", outcome: "champion", teamKey });

describe("season markets settle", () => {
  it("a_clinched_title_closes_betting_then_settles", async () => {
    // Arsenal 15 clear with 2 games left each: champions with a month to go.
    const s = source({ table: [row("arsenal", 1, 4, 30), row("chelsea", 2, 4, 15), row("leeds", 3, 4, 10)], remaining: [{ home: "arsenal", away: "chelsea" }, { home: "chelsea", away: "leeds" }, { home: "leeds", away: "arsenal" }] });
    const t = await setup(s.src, NOW);
    const m = await addSeason(t.db, title("arsenal"), SEASON_END);
    await t.resolver.tick();
    expect(t.calls.setClose).toEqual([Math.floor(NOW.getTime() / 1000) - 60]);
    expect(t.calls.resolve).toEqual([{ outcome: "yes" }]);
    const [after] = await t.db.select().from(markets).where(eq(markets.id, m.id));
    expect(after.closeAt.getTime()).toBe((Math.floor(NOW.getTime() / 1000) - 60) * 1000);
    expect((after.evidence as { outcome: string }).outcome).toBe("yes");
    expect(t.calls.payout).toBe(1);
  });

  it("an_open_race_stays_open_and_is_checked_hourly", async () => {
    const s = source({ table: [row("arsenal", 1, 4, 20), row("chelsea", 2, 4, 18), row("leeds", 3, 4, 10)], remaining: [{ home: "arsenal", away: "chelsea" }, { home: "chelsea", away: "leeds" }, { home: "leeds", away: "arsenal" }] });
    const t = await setup(s.src, NOW);
    await addSeason(t.db, title("arsenal"), SEASON_END);
    await t.resolver.tick();
    await t.resolver.tick();
    expect(s.reads.table).toBe(1);
    t.clock.now = new Date(NOW.getTime() + HOUR + 1);
    await t.resolver.tick();
    expect(s.reads.table).toBe(2);
    expect(t.calls.resolve).toEqual([]);
    expect(t.calls.setClose).toEqual([]);
  });

  it("the_final_table_settles_after_the_close", async () => {
    const s = source({ table: [row("chelsea", 1, 4, 24), row("arsenal", 2, 4, 24), row("leeds", 3, 4, 3)], remaining: [] });
    const t = await setup(s.src, new Date(SEASON_END.getTime() + 3 * HOUR));
    await addSeason(t.db, title("arsenal"), SEASON_END);
    await t.resolver.tick();
    expect(t.calls.setClose).toEqual([]); // already closed
    expect(t.calls.resolve).toEqual([{ outcome: "no" }]);
  });

  it("no_answer_long_after_the_close_refunds_everyone", async () => {
    const s = source({ table: [row("arsenal", 1, 3, 24), row("chelsea", 2, 4, 24), row("leeds", 3, 4, 3)], remaining: [] }); // table never completes
    const t = await setup(s.src, new Date(SEASON_END.getTime() + 73 * HOUR));
    await addSeason(t.db, title("arsenal"), SEASON_END);
    await t.resolver.tick();
    expect(t.calls.resolve).toEqual([{ outcome: "void" }]);
  });
});

describe("Champions League winner settles", () => {
  const ucl = (teamKey: string): SeasonSpec => ({ kind: "season", league: "uefa.champions", outcome: "champion", teamKey });
  const SEASON_OVER = new Date("2027-07-01T03:59:00Z");

  it("betting_closes_at_the_final_kickoff_once_they_are_in_it", async () => {
    const final = new Date("2027-05-29T19:00:00Z");
    const s = source({ cup: "alive", final });
    const t = await setup(s.src, NOW);
    const m = await addSeason(t.db, ucl("paris-saint-germain"), SEASON_OVER);
    await t.resolver.tick();
    expect(t.calls.setClose).toEqual([final.getTime() / 1000]);
    const [after] = await t.db.select().from(markets).where(eq(markets.id, m.id));
    expect(after.closeAt.toISOString()).toBe(final.toISOString());
    expect(t.calls.resolve).toEqual([]);
  });

  it("knocked_out_settles_no_at_once", async () => {
    const s = source({ cup: "out" });
    const t = await setup(s.src, NOW);
    await addSeason(t.db, ucl("arsenal"), SEASON_OVER);
    await t.resolver.tick();
    expect(t.calls.setClose).toEqual([Math.floor(NOW.getTime() / 1000) - 60]);
    expect(t.calls.resolve).toEqual([{ outcome: "no" }]);
  });

  it("winning_the_final_settles_yes", async () => {
    const s = source({ cup: "won" });
    const t = await setup(s.src, new Date("2027-05-29T22:00:00Z"));
    await addSeason(t.db, ucl("paris-saint-germain"), new Date("2027-05-29T19:00:00Z"));
    await t.resolver.tick();
    expect(t.calls.setClose).toEqual([]);
    expect(t.calls.resolve).toEqual([{ outcome: "yes" }]);
  });

  it("without_season_data_season_markets_wait", async () => {
    const made = await createDb({ memory: true });
    close = made.close;
    const ch = chain();
    const r = new Resolver({ db: made.db, chain: ch.c, providers: {}, houseAddress: HOUSE, now: () => new Date(SEASON_END.getTime() + HOUR), log: () => {} });
    await addSeason(made.db, title("arsenal"), SEASON_END);
    await r.tick(); // must not throw on a market with no fixture
    expect(ch.calls.resolve).toEqual([]);
  });
});

describe("season market cards", () => {
  it("card_names_the_competition_and_season", async () => {
    const made = await createDb({ memory: true });
    close = made.close;
    const m = await addSeason(made.db, title("arsenal"), SEASON_END);
    const c = await card(made.db, m, "00000000-0000-0000-0000-000000000000");
    expect(c.season).toEqual({ league: "Premier League", label: "2026-27" });
    expect(c.match).toBeUndefined();
  });
});
