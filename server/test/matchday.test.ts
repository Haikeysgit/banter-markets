import { eq, isNull } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";

import { createDb } from "../src/db/client.js";
import { markets } from "../src/db/schema.js";
import type { Fixture, FootballProvider } from "../src/football/types.js";
import { MATCHDAY_LIQUIDITY } from "../src/agent/draft.js";
import { runMatchday } from "../src/markets/matchday.js";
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
      expect(m.liquidity).toBe(MATCHDAY_LIQUIDITY); // 5,000 test USD pot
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
