// Opening odds from form (spec, "Market maker"): how the same claim went in recent matches. Team
// markets read both teams' recent matches, so Barcelona v Osasuna never opens at 50/50.
import { describe, expect, it } from "vitest";

import { openingOdds } from "../src/agent/odds.js";
import { EspnProvider } from "../src/football/espn.js";
import { recentOutcomes, type RecentSource } from "../src/football/history.js";
import type { Fixture, MatchStats, PlayerStat } from "../src/football/types.js";

const KICKOFF = new Date("2026-12-23T20:00:00Z");
const UPCOMING: Fixture = {
  key: "barcelona|osasuna|2026-12-23",
  league: "esp.1",
  providerIds: { espn: "esp.1:7000" },
  home: { key: "barcelona", name: "Barcelona" },
  away: { key: "osasuna", name: "Osasuna" },
  kickoffUtc: KICKOFF,
  status: "scheduled",
};

let ids = 0;
/** A finished match `daysAgo` before kickoff, `us` scoring `gf` against `them`. */
function past(us: string, them: string, gf: number, ga: number, daysAgo = 7): Fixture {
  const id = String(++ids);
  const d = new Date(KICKOFF.getTime() - daysAgo * 86_400_000);
  return {
    key: `${us}|${them}|${d.toISOString().slice(0, 10)}`,
    league: "esp.1",
    providerIds: { espn: `esp.1:${id}` },
    home: { key: us, name: us },
    away: { key: them, name: them },
    kickoffUtc: d,
    status: "finished",
    score90: { home: gf, away: ga },
  };
}

function source(games: Record<string, Fixture[]>, stats: Record<string, MatchStats> = {}): RecentSource & { statCalls: string[] } {
  const statCalls: string[] = [];
  return {
    statCalls,
    recentResults: async (_id, teamKey, before, limit) =>
      (games[teamKey] ?? []).filter((g) => g.kickoffUtc < before).sort((a, b) => b.kickoffUtc.getTime() - a.kickoffUtc.getTime()).slice(0, limit),
    getMatchStats: async (id) => {
      statCalls.push(id);
      return stats[id] ?? null;
    },
  };
}

const wins = (team: string, n: number) => Array.from({ length: n }, (_, i) => past(team, `rival-${i}`, 2, 0, i + 1));
const draws = (team: string, n: number) => Array.from({ length: n }, (_, i) => past(team, `rival-d${i}`, 1, 1, i + 20));
const losses = (team: string, n: number) => Array.from({ length: n }, (_, i) => past(team, `rival-l${i}`, 0, 1, i + 40));

describe("opening odds from recent matches", () => {
  it("team_win_reads_both_teams_form", async () => {
    // Barcelona won 6 of their last 8; Osasuna lost 6 of their last 8. 12 of 16 say YES: 75%.
    const src = source({
      barcelona: [...wins("barcelona", 6), ...draws("barcelona", 2)],
      osasuna: [...wins("osasuna", 1), ...draws("osasuna", 1), ...losses("osasuna", 6)],
    });
    const got = await recentOutcomes(src)({ kind: "team_win", teamKey: "barcelona" }, UPCOMING);
    expect(got).toHaveLength(16);
    expect(openingOdds(got)).toBe(7500);
    // The underdog's side of the same match is priced from the same form: 1 + 0 of 16.
    const under = await recentOutcomes(src)({ kind: "team_win", teamKey: "osasuna" }, UPCOMING);
    expect(openingOdds(under)).toBe(1000);
  });

  it("clean_sheet_counts_opponent_failing_to_score", async () => {
    // Barcelona kept 2 clean sheets in 4; Osasuna failed to score in 3 of 4.
    const src = source({
      barcelona: [past("barcelona", "a", 1, 0, 1), past("barcelona", "b", 2, 0, 2), past("barcelona", "c", 1, 1, 3), past("barcelona", "d", 0, 2, 4)],
      osasuna: [past("osasuna", "e", 0, 0, 1), past("osasuna", "f", 0, 3, 2), past("osasuna", "g", 0, 1, 3), past("osasuna", "h", 2, 1, 4)],
    });
    const got = await recentOutcomes(src)({ kind: "clean_sheet", teamKey: "barcelona" }, UPCOMING);
    expect(got.filter((o) => o === "yes")).toHaveLength(5);
    expect(got).toHaveLength(8);
  });

  it("scoreline_is_read_from_each_side", async () => {
    // "Barcelona 2-0 Osasuna" means Barcelona score 2 and concede 0, home or away; Osasuna score
    // 0 and concede 2. Barcelona: 2 of 3 (one an away win). Osasuna: 1 of 2. Together 3 of 5.
    const away = past("barcelona", "c", 0, 0, 3);
    [away.home, away.away, away.score90] = [{ key: "c", name: "c" }, { key: "barcelona", name: "barcelona" }, { home: 0, away: 2 }];
    const src = source({
      barcelona: [past("barcelona", "a", 2, 0, 1), past("barcelona", "b", 1, 0, 2), away],
      osasuna: [past("osasuna", "e", 0, 2, 1), past("osasuna", "f", 1, 1, 2)],
    });
    const got = await recentOutcomes(src)({ kind: "scoreline", home: 2, away: 0 }, UPCOMING);
    expect(got).toHaveLength(5);
    expect(got.filter((o) => o === "yes")).toHaveLength(3);
  });

  it("player_market_reads_only_the_players_team_and_their_stats", async () => {
    const games = wins("barcelona", 4);
    const p = (goals: number): PlayerStat => ({
      playerKey: "lewy", name: "Robert Lewandowski", teamKey: "barcelona", started: true, played: true, minutes: 90,
      goals, penaltyGoals: 0, ownGoals: 0, assists: 0, yellow: 0, red: 0, shots: 3, shotsOnTarget: 1,
      foulsCommitted: 0, foulsWon: 0, offsides: 0, saves: null,
    });
    const stats: Record<string, MatchStats> = {};
    games.forEach((g, i) => (stats[g.providerIds.espn] = { players: [p(i < 3 ? 1 : 0)], teams: [], events: [] }));
    const src = source({ barcelona: games, osasuna: losses("osasuna", 8) }, stats);
    const got = await recentOutcomes(src)(
      { kind: "player_stat", player: { name: "Robert Lewandowski", teamKey: "barcelona" }, stat: "goals", op: "gte", n: 1 },
      UPCOMING,
    );
    expect(got).toEqual(["yes", "yes", "yes", "no"]);
    expect(src.statCalls.every((id) => games.some((g) => g.providerIds.espn === id))).toBe(true);
  });

  it("score_only_markets_need_no_match_stats", async () => {
    const src = source({ barcelona: wins("barcelona", 5), osasuna: losses("osasuna", 5) });
    await recentOutcomes(src)({ kind: "total_goals", op: "gte", n: 3 }, UPCOMING);
    expect(src.statCalls).toEqual([]);
  });

  it("uses_at_most_eight_matches_a_team_and_none_after_kickoff", async () => {
    const later = past("barcelona", "future", 5, 0, -2);
    const src = source({ barcelona: [later, ...wins("barcelona", 12)], osasuna: [] });
    const got = await recentOutcomes(src)({ kind: "team_win", teamKey: "barcelona" }, UPCOMING);
    expect(got).toHaveLength(8);
  });

  it("a_match_between_the_two_teams_counts_once", async () => {
    const h2h = past("barcelona", "osasuna", 3, 0, 1);
    const src = source({ barcelona: [h2h, ...wins("barcelona", 2)], osasuna: [h2h, ...losses("osasuna", 2)] });
    const got = await recentOutcomes(src)({ kind: "team_win", teamKey: "barcelona" }, UPCOMING);
    expect(got).toHaveLength(5);
  });

  it("slow_data_gives_up_instead_of_holding_the_draft", async () => {
    const src: RecentSource = { recentResults: () => new Promise(() => {}), getMatchStats: async () => null };
    await expect(recentOutcomes(src, { timeoutMs: 50 })({ kind: "draw" }, UPCOMING)).rejects.toThrow(/timed out/);
  });
});

describe("ESPN recent results", () => {
  const summary = {
    header: {
      competitions: [{
        date: "2026-12-23T20:00Z",
        status: { type: { name: "STATUS_SCHEDULED" } },
        competitors: [
          { homeAway: "home", team: { id: "83", displayName: "Barcelona" } },
          { homeAway: "away", team: { id: "97", displayName: "Osasuna" } },
        ],
      }],
    },
  };
  const ev = (id: string, date: string, league: string, done: boolean, hs: number, as: number) => ({
    id,
    date,
    league: { slug: league },
    competitions: [{
      date,
      status: { type: { name: done ? "STATUS_FULL_TIME" : "STATUS_SCHEDULED", completed: done } },
      competitors: [
        { homeAway: "home", team: { id: "83", displayName: "Barcelona" }, score: { value: hs, displayValue: String(hs) } },
        { homeAway: "away", team: { id: "1", displayName: "Real Sociedad" }, score: { value: as, displayValue: String(as) } },
      ],
    }],
  });
  const schedule = {
    events: [
      ev("11", "2026-12-12T20:00Z", "esp.1", true, 1, 1),
      ev("12", "2026-12-19T20:00Z", "esp.1", true, 3, 0),
      ev("13", "2026-12-15T20:00Z", "esp.copa_del_rey", true, 2, 1),
      ev("14", "2026-12-30T20:00Z", "esp.1", false, 0, 0),
    ],
  };

  it("lists_a_teams_finished_matches_newest_first_across_competitions", async () => {
    const urls: string[] = [];
    const espn = new EspnProvider(async (url) => {
      urls.push(url);
      if (url.includes("/summary?event=7000")) return summary;
      if (url.endsWith("/all/teams/83/schedule")) return schedule;
      return undefined;
    });
    const got = await espn.recentResults("esp.1:7000", "barcelona", KICKOFF, 2);
    expect(got.map((f) => f.providerIds.espn)).toEqual(["esp.1:12", "esp.copa_del_rey:13"]);
    expect(got[0]).toMatchObject({ status: "finished", score90: { home: 3, away: 0 }, home: { key: "barcelona" } });
    expect(await espn.recentResults("esp.1:7000", "nobody", KICKOFF, 2)).toEqual([]);
  });
});
