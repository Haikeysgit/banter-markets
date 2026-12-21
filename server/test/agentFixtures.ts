// Upcoming fixtures and a player list for agent tests. "Now" is 2026-12-20 23:30 UTC, which is
// already 21 December in Lagos.
import type { PlayerCandidate } from "../src/football/entityIndex.js";
import type { Fixture, FootballProvider } from "../src/football/types.js";
import type { DraftDeps } from "../src/agent/draft.js";

export const NOW = new Date("2026-12-20T23:30:00Z");
export const TZ = "Africa/Lagos";

function fx(league: string, home: [string, string], away: [string, string], kickoff: string, espnId: string, fplId?: string): Fixture {
  const k = new Date(kickoff);
  return {
    key: `${home[0]}|${away[0]}|${kickoff.slice(0, 10)}`,
    league,
    providerIds: { espn: `${league}:${espnId}`, ...(fplId ? { fpl: fplId } : {}) },
    home: { key: home[0], name: home[1] },
    away: { key: away[0], name: away[1] },
    kickoffUtc: k,
    status: "scheduled",
  };
}

export const FIXTURES: Fixture[] = [
  fx("eng.1", ["chelsea", "Chelsea"], ["aston-villa", "Aston Villa"], "2026-12-21T20:00:00Z", "9001", "17:171"),
  fx("eng.1", ["arsenal", "Arsenal"], ["everton", "Everton"], "2026-12-22T19:30:00Z", "9002", "17:172"),
  fx("eng.1", ["liverpool", "Liverpool"], ["leeds-united", "Leeds United"], "2026-12-26T15:00:00Z", "9003", "18:181"),
  fx("eng.1", ["manchester-city", "Manchester City"], ["tottenham-hotspur", "Tottenham Hotspur"], "2026-12-26T17:30:00Z", "9004", "18:182"),
  fx("esp.1", ["barcelona", "Barcelona"], ["real-madrid", "Real Madrid"], "2026-12-23T20:00:00Z", "9005"),
];

function provider(id: string, list: Fixture[]): FootballProvider {
  return {
    id,
    leagues: [...new Set(list.map((f) => f.league))],
    async getFixtures(from, to) {
      return list.filter((f) => f.kickoffUtc >= from && f.kickoffUtc <= to);
    },
    async getFixture(pid) {
      return list.find((f) => f.providerIds[id] === pid) ?? null;
    },
    async getLineups() {
      return null;
    },
    async getPlayerStats() {
      return null;
    },
    async getMatchStats() {
      return null;
    },
  };
}

const espnList = FIXTURES.map((f) => ({ ...f, providerIds: { espn: f.providerIds.espn } }));
const fplList = FIXTURES.filter((f) => f.providerIds.fpl).map((f) => ({ ...f, league: "eng.1", providerIds: { fpl: f.providerIds.fpl } }));

const pc = (name: string, teamKey: string, aliases: string[] = []): PlayerCandidate => ({
  playerKey: `${teamKey}:${name.toLowerCase().replace(/[^a-z]+/g, "-")}`,
  name,
  teamKey,
  aliases,
});

/** Both spellings appear, as in the real directory (ESPN line-ups plus FPL squads). */
export const PLAYERS: PlayerCandidate[] = [
  pc("Bukayo Saka", "arsenal"),
  pc("Gabriel Magalhães", "arsenal"),
  pc("Gabriel Martinelli", "arsenal"),
  pc("Gabriel Martinelli Silva", "arsenal"),
  pc("Declan Rice", "arsenal"),
  pc("Cole Palmer", "chelsea"),
  pc("Moisés Caicedo", "chelsea"),
  pc("Erling Haaland", "manchester-city"),
  pc("Mohamed Salah", "liverpool"),
  pc("Lamine Yamal", "barcelona"),
  pc("Kylian Mbappé", "real-madrid"),
];

export function draftDeps(overrides: Partial<DraftDeps> = {}): DraftDeps {
  return {
    espn: provider("espn", espnList),
    fpl: provider("fpl", fplList),
    players: async () => PLAYERS,
    ...overrides,
  };
}
