// ESPN season data for season-long markets: the table, the fixtures left, and where a team stands
// in the Champions League.
import { describe, expect, it } from "vitest";

import { EspnSeason } from "../src/season/espnSeason.js";

const stat = (name: string, value: number) => ({ name, value });
const entry = (id: string, name: string, rank: number, played: number, points: number, gf: number, ga: number) => ({
  team: { id, displayName: name },
  stats: [stat("rank", rank), stat("gamesPlayed", played), stat("points", points), stat("pointsFor", gf), stat("pointsAgainst", ga)],
});
const fixture = (id: string, date: string, home: [string, string], away: [string, string], done = false, extra: object = {}) => ({
  id,
  date,
  ...extra,
  competitions: [{
    date,
    status: { type: { name: done ? "STATUS_FULL_TIME" : "STATUS_SCHEDULED", completed: done } },
    competitors: [
      { homeAway: "home", team: { id: home[0], displayName: home[1] }, ...(done ? { score: { value: 1 } } : {}) },
      { homeAway: "away", team: { id: away[0], displayName: away[1] }, ...(done ? { score: { value: 0 } } : {}) },
    ],
  }],
});

const EPL = {
  season: { year: 2026, displayName: "2026-27 English Premier League" },
  children: [{ standings: { entries: [entry("359", "Arsenal", 1, 16, 37, 28, 14), entry("363", "Chelsea", 2, 16, 33, 30, 18), entry("357", "Leeds United", 3, 16, 20, 15, 25)] } }],
};
const SCHED: Record<string, object> = {
  "359": { events: [fixture("1", "2027-05-30T15:00Z", ["359", "Arsenal"], ["357", "Leeds United"]), fixture("2", "2027-01-04T15:00Z", ["363", "Chelsea"], ["359", "Arsenal"]), fixture("0", "2026-12-01T15:00Z", ["359", "Arsenal"], ["363", "Chelsea"], true)] },
  "363": { events: [fixture("2", "2027-01-04T15:00Z", ["363", "Chelsea"], ["359", "Arsenal"]), fixture("3", "2027-05-30T15:00Z", ["363", "Chelsea"], ["357", "Leeds United"])] },
  "357": { events: [fixture("1", "2027-05-30T15:00Z", ["359", "Arsenal"], ["357", "Leeds United"]), fixture("3", "2027-05-30T15:00Z", ["363", "Chelsea"], ["357", "Leeds United"]), fixture("4", "2027-05-29T19:00Z", ["357", "Leeds United"], ["999", "Wolves"])] },
};

function fakeFetch(extra: Record<string, unknown> = {}) {
  return async (url: string) => {
    for (const [k, v] of Object.entries(extra)) if (url.includes(k)) return v;
    if (url.endsWith("/eng.1/standings")) return EPL;
    const m = url.match(/\/eng\.1\/teams\/(\d+)\/schedule\?fixture=true$/);
    if (m) return SCHED[m[1]];
    return undefined;
  };
}

describe("ESPN season data", () => {
  it("table_rows_from_standings", async () => {
    const s = new EspnSeason(fakeFetch());
    const t = await s.table("eng.1");
    expect(t[0]).toEqual({ teamKey: "arsenal", name: "Arsenal", played: 16, points: 37, gf: 28, ga: 14, rank: 1, espnId: "359" });
    expect(await s.year("eng.1")).toEqual({ year: 2026, label: "2026-27" });
  });

  it("remaining_fixtures_are_unplayed_league_games_once_each", async () => {
    const s = new EspnSeason(fakeFetch());
    const left = await s.remaining("eng.1");
    // Match 0 is played; match 4 is against a team outside this table (a stale schedule entry).
    expect(left.map((f) => f.id).sort()).toEqual(["1", "2", "3"]);
    expect(left.find((f) => f.id === "2")).toMatchObject({ home: "chelsea", away: "arsenal" });
  });

  it("league_closes_when_the_final_round_starts", async () => {
    const s = new EspnSeason(fakeFetch());
    expect((await s.closeAt("eng.1"))!.toISOString()).toBe("2027-05-30T15:00:00.000Z");
  });

  it("champions_league_status_from_results", async () => {
    const UCL = { season: { year: 2026 }, children: [{ standings: { entries: [entry("86", "Real Madrid", 1, 8, 21, 20, 5), entry("83", "Barcelona", 2, 8, 18, 18, 9), entry("98", "Bodo", 30, 8, 4, 6, 18)] } }] };
    const knockedOut = { events: [fixture("50", "2027-03-11T20:00Z", ["83", "Barcelona"], ["86", "Real Madrid"], true)] };
    (knockedOut.events[0].competitions[0] as any).notes = [{ headline: "2nd Leg - Real Madrid advance 4-3 on aggregate" }];
    (knockedOut.events[0].competitions[0].competitors[0] as any).advance = false;
    (knockedOut.events[0].competitions[0].competitors[1] as any).advance = true;
    const champion = { events: [fixture("60", "2027-05-29T19:00Z", ["86", "Real Madrid"], ["5", "Inter"], true, { season: { year: 2026, slug: "final" } })] };
    (champion.events[0].competitions[0].competitors[0] as any).winner = true;
    const s = new EspnSeason(fakeFetch({
      "/uefa.champions/standings": UCL,
      "/uefa.champions/teams/83/schedule": knockedOut,
      "/uefa.champions/teams/86/schedule": champion,
      "/uefa.champions/teams/98/schedule": { events: [] },
    }));
    expect(await s.cupStatus("barcelona")).toBe("out");
    expect(await s.cupStatus("real-madrid")).toBe("won");
    // League phase over (everyone has played 8) and 30th: out.
    expect(await s.cupStatus("bodo")).toBe("out");
    expect(await s.cupStatus("arsenal")).toBeUndefined(); // not in it
  });

  it("a_league_phase_defeat_is_not_an_exit", async () => {
    // ESPN marks some league-phase games advance: false; only a tie's deciding leg is an exit.
    const UCL = { season: { year: 2026 }, children: [{ standings: { entries: [entry("359", "Arsenal", 9, 6, 11, 11, 8)] } }] };
    const lost = { events: [fixture("80", "2026-12-09T20:00Z", ["9", "Inter"], ["359", "Arsenal"], true, { season: { year: 2026 } })] };
    (lost.events[0].competitions[0].competitors[1] as any).advance = false;
    const s = new EspnSeason(fakeFetch({ "/uefa.champions/standings": UCL, "/uefa.champions/teams/359/schedule": lost }));
    expect(await s.cupStatus("arsenal")).toBe("alive");
  });

  it("last_seasons_results_never_count", async () => {
    const UCL = { season: { year: 2026 }, children: [{ standings: { entries: [entry("359", "Arsenal", 3, 6, 15, 14, 5)] } }] };
    // Arsenal lost the 2025-26 final; ESPN's schedule can still list it.
    const lastFinal = { events: [fixture("70", "2026-05-30T19:00Z", ["5", "Paris Saint-Germain"], ["359", "Arsenal"], true, { season: { year: 2025, slug: "final" } })] };
    (lastFinal.events[0].competitions[0].competitors[1] as any).winner = false;
    const s = new EspnSeason(fakeFetch({ "/uefa.champions/standings": UCL, "/uefa.champions/teams/359/schedule": lastFinal }));
    expect(await s.cupStatus("arsenal")).toBe("alive");
  });

  it("champions_league_still_alive", async () => {
    const UCL = { season: { year: 2026 }, children: [{ standings: { entries: [entry("86", "Real Madrid", 1, 6, 15, 14, 5), entry("98", "Bodo", 30, 6, 4, 6, 18)] } }] };
    const s = new EspnSeason(fakeFetch({ "/uefa.champions/standings": UCL, "/uefa.champions/teams/": { events: [] } }));
    expect(await s.cupStatus("bodo")).toBe("alive"); // league phase still going
    const teams = await s.cupTeams();
    expect(teams.find((t) => t.teamKey === "real-madrid")).toMatchObject({ gfPerGame: 14 / 6, gaPerGame: 5 / 6, alive: true });
  });

  it("final_kickoff_when_the_team_is_in_it", async () => {
    const final = { events: [fixture("60", "2027-05-29T19:00Z", ["86", "Real Madrid"], ["5", "Inter"], false, { season: { year: 2026, slug: "final" } })] };
    const UCL = { season: { year: 2026 }, children: [{ standings: { entries: [entry("86", "Real Madrid", 1, 8, 21, 20, 5)] } }] };
    const s = new EspnSeason(fakeFetch({ "/uefa.champions/standings": UCL, "/uefa.champions/teams/86/schedule": final }));
    expect((await s.finalKickoff("real-madrid"))!.toISOString()).toBe("2027-05-29T19:00:00.000Z");
  });
});
