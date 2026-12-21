// Upcoming matches and players for browser end-to-end tests, always in the future relative to
// when the test server starts, so BanterAI can draft real-looking markets with no network.
import type { PlayerCandidate } from "../football/entityIndex.js";
import type { Fixture, FootballProvider } from "../football/types.js";

const H = 3_600_000;

function fx(league: string, home: [string, string], away: [string, string], kickoff: Date, id: string, fplId?: string): Fixture {
  return {
    key: `${home[0]}|${away[0]}|${kickoff.toISOString().slice(0, 10)}`,
    league,
    providerIds: { espn: `${league}:${id}`, ...(fplId ? { fpl: fplId } : {}) },
    home: { key: home[0], name: home[1] },
    away: { key: away[0], name: away[1] },
    kickoffUtc: kickoff,
    status: "scheduled",
  };
}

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

export function e2eFootball(now = new Date()) {
  const at = (h: number) => new Date(Math.floor((now.getTime() + h * H) / 60_000) * 60_000);
  const fixtures = [
    fx("eng.1", ["arsenal", "Arsenal"], ["chelsea", "Chelsea"], at(30), "1", "20:201"),
    fx("eng.1", ["manchester-city", "Manchester City"], ["liverpool", "Liverpool"], at(54), "2", "20:202"),
    fx("esp.1", ["barcelona", "Barcelona"], ["real-madrid", "Real Madrid"], at(78), "3"),
  ];
  const pc = (name: string, teamKey: string): PlayerCandidate => ({ playerKey: `${teamKey}:${name.toLowerCase().replace(/\W+/g, "-")}`, name, teamKey, aliases: [] });
  const players = [pc("Bukayo Saka", "arsenal"), pc("Cole Palmer", "chelsea"), pc("Erling Haaland", "manchester-city"), pc("Mohamed Salah", "liverpool"), pc("Lamine Yamal", "barcelona")];
  return {
    espn: provider("espn", fixtures.map((f) => ({ ...f, providerIds: { espn: f.providerIds.espn } }))),
    fpl: provider("fpl", fixtures.filter((f) => f.providerIds.fpl).map((f) => ({ ...f, providerIds: { fpl: f.providerIds.fpl } }))),
    players: async () => players,
  };
}
