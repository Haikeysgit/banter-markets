import { eq, isNull } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";

import { createDb } from "../src/db/client.js";
import { markets } from "../src/db/schema.js";
import type { Fixture, FootballProvider } from "../src/football/types.js";
import { MATCHDAY_LIQUIDITY } from "../src/agent/draft.js";
import { runFeatured, runMatchday } from "../src/markets/matchday.js";
import type { MarketSubject } from "../src/resolver/rules.js";
import { Hub, type StreamEvent } from "../src/stream/hub.js";

const NOW = new Date("2026-12-26T05:00:00Z"); // 06:00 in Lagos, the morning run
const H = 3_600_000;

function fx(league: string, home: [string, string], away: [string, string], inHours: number, id: string, fplId?: string): Fixture {
  const k = new Date(NOW.getTime() + inHours * H);
  return { key: `${home[0]}|${away[0]}|${k.toISOString().slice(0, 10)}`, league, providerIds: { espn: `${league}:${id}`, ...(fplId ? { fpl: fplId } : {}) }, home: { key: home[0], name: home[1] }, away: { key: away[0], name: away[1] }, kickoffUtc: k, status: "scheduled" };
}

const FIX = [
  fx("eng.1", ["arsenal", "Arsenal"], ["chelsea", "Chelsea"], 10, "1", "19:1"),
  fx("uefa.champions", ["barcelona", "Barcelona"], ["manchester-city", "Manchester City"], 30, "2"),
  fx("esp.1", ["real-madrid", "Real Madrid"], ["sevilla", "Sevilla"], 12, "3"), // La Liga isn't on Matchday
  fx("eng.1", ["liverpool", "Liverpool"], ["everton", "Everton"], 40, "4", "19:4"), // beyond 36 hours
];

function provider(id: string, list: Fixture[]): FootballProvider {
  return {
    id,
    leagues: [...new Set(list.map((f) => f.league))],
    getFixtures: async (from, to) => list.filter((f) => f.kickoffUtc >= from && f.kickoffUtc <= to),
    getFixture: async (pid) => list.find((f) => f.providerIds[id] === pid) ?? null,
    getLineups: async () => null,
    getPlayerStats: async () => null,
    getMatchStats: async () => null,
  };
}

const PLAYERS = [
  { playerKey: "arsenal:kai-havertz", name: "Kai Havertz", teamKey: "arsenal", aliases: [] },
  { playerKey: "chelsea:cole-palmer", name: "Cole Palmer", teamKey: "chelsea", aliases: [] },
];
const TOP: Record<string, string> = { arsenal: "Kai Havertz", chelsea: "Cole Palmer" };

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

async function setup() {
  const made = await createDb({ memory: true });
  close = made.close;
  const hub = new Hub();
  const events: StreamEvent[] = [];
  hub.subscribe(["global"], undefined, (e) => events.push(e));
  const created: string[] = [];
  const deps = {
    db: made.db,
    hub,
    chain: { createMarket: async (m: { onchainId: Buffer }) => (created.push(Buffer.from(m.onchainId).toString("hex")), `tx${created.length}`) },
    draft: {
      espn: provider("espn", FIX.map((f) => ({ ...f, providerIds: { espn: f.providerIds.espn } }))),
      fpl: provider("fpl", FIX.filter((f) => f.providerIds.fpl).map((f) => ({ ...f, providerIds: { fpl: f.providerIds.fpl } }))),
      players: async () => PLAYERS,
    },
    topScorer: async (teamKey: string) => TOP[teamKey],
    now: () => NOW,
  };
  return { db: made.db, deps, created, events };
}

describe("featured public markets", () => {
  it("one_live_market_of_each_kind_with_its_own_odds", async () => {
    const t = await setup();
    const table = [["arsenal", "Arsenal", 40], ["liverpool", "Liverpool", 35], ["chelsea", "Chelsea", 30], ["everton", "Everton", 20], ["manchester-united", "Manchester United", 18]] as const;
    const season = {
      table: async () => table.map(([teamKey, name, points], i) => ({ teamKey, name, points, played: 5, gf: 10, ga: 8, rank: i + 1 })),
      remaining: async () => [{ home: "liverpool", away: "arsenal" }, { home: "everton", away: "liverpool" }, { home: "chelsea", away: "liverpool" }, ...Array.from({ length: 6 }, () => ({ home: "manchester-united", away: "everton" }))],
      closeAt: async () => new Date(Date.now() + 90 * 86_400_000),
      year: async () => ({ year: 2026, label: "2026-27" }),
      cupStatus: async () => undefined, cupTeams: async () => [], cupRoundsLeft: async () => 4,
    };
    const odds: Record<string, number> = { team_win: 4600, player_stat: 2800, total_goals: 6000, both_teams_score: 6100 };
    const deps = { ...t.deps, draft: { ...t.deps.draft, season, price: async (s: { kind: string }) => odds[s.kind] } };
    expect(await runFeatured(deps)).toBe(6);
    const live = await t.db.select().from(markets).where(isNull(markets.circleId));
    expect(live.map((m) => m.kind).sort()).toEqual(["both_teams_score", "player_stat", "season", "season", "team_win", "total_goals"]);
    // Season-long: the title race, and the one everybody argues about.
    expect(live.filter((m) => m.kind === "season").map((m) => m.question).sort()).toEqual(["Will Arsenal win the Premier League 2026-27?", "Will Manchester United be relegated from the Premier League?"]);
    for (const m of live) if (m.kind !== "season") expect(m.p0Bps, m.kind).toBe(odds[m.kind]);
    expect(new Set(live.filter((m) => m.kind !== "season").map((m) => (m.subject as { fixture: { key: string } }).fixture.key)).size).toBeGreaterThan(1);
    expect(await runFeatured(deps)).toBe(0); // the board is full
    // One closes: only that kind is replaced.
    await t.db.update(markets).set({ status: "resolved_yes" }).where(eq(markets.kind, "total_goals"));
    expect(await runFeatured(deps)).toBe(1);
  });
});

describe("Matchday", () => {
  it("matchday_creates_markets_once_per_fixture", async () => {
    const t = await setup();
    const first = await runMatchday(t.deps);
    // Arsenal v Chelsea: who wins, plus each side's top scorer. Barcelona v Man City: who wins.
    expect(first).toBe(4);
    const rows = await t.db.select().from(markets).where(isNull(markets.circleId));
    const said = rows.map((m) => (m.subject as MarketSubject).spec);
    expect(said).toEqual(
      expect.arrayContaining([
        { kind: "team_win", teamKey: "arsenal" },
        { kind: "team_win", teamKey: "barcelona" },
        expect.objectContaining({ kind: "player_stat", player: expect.objectContaining({ name: "Kai Havertz" }), stat: "goals", op: "gte", n: 1 }),
        expect.objectContaining({ kind: "player_stat", player: expect.objectContaining({ name: "Cole Palmer" }), stat: "goals", op: "gte", n: 1 }),
      ]),
    );
    for (const m of rows) {
      expect(m.status).toBe("open"); // live on-chain, not a draft
      expect(m.liquidity).toBe(MATCHDAY_LIQUIDITY); // the house's pool
      expect(m.creatorId).toBeNull();
    }
    expect(t.created).toHaveLength(4);
    expect(t.events.filter((e) => e.type === "market")).toHaveLength(4);
    // The next run (or a restart) adds nothing twice.
    expect(await runMatchday(t.deps)).toBe(0);
    expect(await t.db.select().from(markets)).toHaveLength(4);
  });

  it("a_failed_on_chain_create_leaves_no_half_made_market", async () => {
    const t = await setup();
    let fail = true;
    t.deps.chain.createMarket = async () => {
      if (fail) throw new Error("rpc down");
      return "tx";
    };
    expect(await runMatchday(t.deps)).toBe(0);
    expect(await t.db.select().from(markets).where(eq(markets.status, "open"))).toHaveLength(0);
    fail = false;
    expect(await runMatchday(t.deps)).toBe(4); // tried again next run
  });
});
