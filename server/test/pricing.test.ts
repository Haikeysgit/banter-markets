// Opening prices the way a bookmaker builds them (spec, "Market maker"): match lines with the
// margin taken out, a goals model fitted to those lines for every score-based claim, and a
// scoring-rate model for players. Recent form is only the fallback.
import { describe, expect, it } from "vitest";

import { americanToProb, devig, lineFromPickcenter } from "../src/pricing/bookmaker.js";
import { fitGoals, scoreProb } from "../src/pricing/poisson.js";
import { openingPrice, type PriceSources } from "../src/pricing/opening.js";
import { playerProb } from "../src/pricing/player.js";
import type { Fixture } from "../src/football/types.js";
import { FplProvider } from "../src/football/fpl.js";
import { EspnProvider } from "../src/football/espn.js";
import { livePriceSources } from "../src/pricing/sources.js";
import { recentPlayerRates } from "../src/football/history.js";
import type { MarketSpec } from "../src/resolver/rules.js";

const F: Fixture = {
  key: "aston-villa|leeds-united|2026-12-26",
  league: "eng.1",
  providerIds: { espn: "eng.1:401878737" },
  home: { key: "aston-villa", name: "Aston Villa" },
  away: { key: "leeds-united", name: "Leeds United" },
  kickoffUtc: new Date("2026-12-26T15:00:00Z"),
  status: "scheduled",
};
// DraftKings on ESPN for this match: Villa +125, Leeds +205, draw +245, 2.5 goals -115/-110.
const PICK = {
  homeTeamOdds: { moneyLine: 125 },
  awayTeamOdds: { moneyLine: 205 },
  drawOdds: { moneyLine: 245 },
  overUnder: 2.5,
  overOdds: -115,
  underOdds: -110,
};

describe("bookmaker lines", () => {
  it("american_odds_become_probabilities", () => {
    expect(americanToProb(125)).toBeCloseTo(0.4444, 4);
    expect(americanToProb(-115)).toBeCloseTo(0.5349, 4);
    expect(americanToProb(100)).toBeCloseTo(0.5, 4);
    expect(americanToProb(0)).toBeUndefined();
    expect(americanToProb(Number.NaN)).toBeUndefined();
  });

  it("margin_is_removed_so_outcomes_sum_to_one", () => {
    const [h, d, a] = devig([americanToProb(125)!, americanToProb(245)!, americanToProb(205)!]);
    expect(h + d + a).toBeCloseTo(1, 9);
    expect(h).toBeCloseTo(0.4184, 3);
    expect(d).toBeCloseTo(0.2729, 3);
    expect(a).toBeCloseTo(0.3087, 3);
  });

  it("pickcenter_reads_into_a_line", () => {
    const line = lineFromPickcenter(PICK)!;
    expect(line.home).toBeCloseTo(0.4184, 3);
    expect(line.total).toMatchObject({ goals: 2.5 });
    expect(line.total!.over).toBeCloseTo(0.5052, 3);
    // Missing a price for one of the three results: no line, never a guess.
    expect(lineFromPickcenter({ ...PICK, drawOdds: {} })).toBeUndefined();
    expect(lineFromPickcenter(undefined)).toBeUndefined();
    // Totals are optional.
    expect(lineFromPickcenter({ ...PICK, overOdds: undefined })!.total).toBeUndefined();
  });
});

describe("goals model", () => {
  it("score_probabilities_follow_poisson", () => {
    const btts = scoreProb({ home: 1.5, away: 1.2 }, { kind: "both_teams_score" }, F);
    expect(btts).toBeCloseTo((1 - Math.exp(-1.5)) * (1 - Math.exp(-1.2)), 3);
    const nil = scoreProb({ home: 1.5, away: 1.2 }, { kind: "scoreline", home: 0, away: 0 }, F);
    expect(nil).toBeCloseTo(Math.exp(-2.7), 4);
    expect(scoreProb({ home: 1.5, away: 1.2 }, { kind: "clean_sheet", teamKey: "aston-villa" }, F)).toBeCloseTo(Math.exp(-1.2), 3);
    expect(scoreProb({ home: 1.5, away: 1.2 }, { kind: "total_goals", op: "lte", n: 0 }, F)).toBeCloseTo(Math.exp(-2.7), 4);
  });

  it("fitted_goals_reproduce_the_bookmaker_line", () => {
    const line = lineFromPickcenter(PICK)!;
    const g = fitGoals(line);
    expect(g.home).toBeGreaterThan(g.away);
    expect(scoreProb(g, { kind: "team_win", teamKey: "aston-villa" }, F)).toBeCloseTo(line.home, 1);
    expect(scoreProb(g, { kind: "draw" }, F)).toBeCloseTo(line.draw, 1);
    expect(scoreProb(g, { kind: "total_goals", op: "gte", n: 3 }, F)).toBeCloseTo(line.total!.over, 1);
  });
});

describe("player model", () => {
  it("scoring_chance_comes_from_rate_and_minutes", () => {
    // Morgan Rogers, Chelsea 2026-27 so far: 6 goals, 3.92 xG, 1,330 minutes in 16 team games.
    const p = playerProb({ stat: "goals", op: "gte", n: 1 }, { count: 6, expected: 3.92, minutes: 1330, teamGames: 16 });
    expect(p).toBeGreaterThan(0.24);
    expect(p).toBeLessThan(0.3);
    // A striker who scores a goal a game is far likelier; a bench player far less.
    expect(playerProb({ stat: "goals", op: "gte", n: 1 }, { count: 16, minutes: 1400, teamGames: 16 })).toBeGreaterThan(0.6);
    expect(playerProb({ stat: "goals", op: "gte", n: 1 }, { count: 1, minutes: 200, teamGames: 30 })).toBeLessThan(0.05);
  });

  it("an_injured_player_barely_plays", () => {
    const fit = playerProb({ stat: "goals", op: "gte", n: 1 }, { count: 6, minutes: 1330, teamGames: 16 });
    const doubt = playerProb({ stat: "goals", op: "gte", n: 1 }, { count: 6, minutes: 1330, teamGames: 16, availability: 0.25 });
    expect(doubt!).toBeLessThan(fit! / 3);
  });

  it("two_or_more_and_exactly_and_at_most_use_the_same_rate", () => {
    const d = { count: 16, minutes: 1440, teamGames: 16 }; // one a game
    const lam = 1;
    expect(playerProb({ stat: "goals", op: "gte", n: 2 }, d)).toBeCloseTo(1 - Math.exp(-lam) * (1 + lam), 3);
    expect(playerProb({ stat: "goals", op: "eq", n: 1 }, d)).toBeCloseTo(lam * Math.exp(-lam), 3);
    expect(playerProb({ stat: "goals", op: "lte", n: 0 }, d)).toBeCloseTo(Math.exp(-lam), 3);
    expect(playerProb({ stat: "goals", op: "gte", n: 1 }, { count: 0, minutes: 0, teamGames: 0 })).toBeUndefined();
  });
});

describe("opening price", () => {
  const sources = (over: Partial<PriceSources> = {}): PriceSources => ({
    line: async () => lineFromPickcenter(PICK),
    form: async () => ["yes", "yes", "yes", "yes", "yes", "yes", "yes", "yes"],
    player: async () => ({ count: 6, expected: 3.92, minutes: 1330, teamGames: 16 }),
    ...over,
  });
  const price = (spec: MarketSpec, s = sources()) => openingPrice(s)(spec, F);

  it("match_result_uses_the_bookmaker_line", async () => {
    expect(await price({ kind: "team_win", teamKey: "aston-villa" })).toBe(4184);
    expect(await price({ kind: "team_win", teamKey: "leeds-united" })).toBe(3087);
    expect(await price({ kind: "draw" })).toBe(2729);
    expect(await price({ kind: "total_goals", op: "gte", n: 3 })).toBe(5052);
    expect(await price({ kind: "total_goals", op: "lte", n: 2 })).toBe(4948);
  });

  it("other_score_claims_come_from_the_fitted_goals", async () => {
    const btts = await price({ kind: "both_teams_score" });
    expect(btts).toBeGreaterThan(4000);
    expect(btts).toBeLessThan(6500);
    expect(await price({ kind: "scoreline", home: 7, away: 0 })).toBe(1000); // floor
  });

  it("players_use_the_rate_model", async () => {
    const p = await price({ kind: "player_stat", player: { name: "Morgan Rogers", teamKey: "chelsea" }, stat: "goals", op: "gte", n: 1 });
    expect(p).toBeGreaterThan(2400);
    expect(p).toBeLessThan(3000);
  });

  it("without_a_line_it_falls_back_to_form", async () => {
    expect(await price({ kind: "team_win", teamKey: "aston-villa" }, sources({ line: async () => undefined }))).toBe(9000);
    expect(await price({ kind: "team_stat", teamKey: "aston-villa", stat: "corners", op: "gte", n: 5 })).toBe(9000);
  });

  it("an_even_money_fallback_is_logged_with_the_reason", async () => {
    const logs: string[] = [];
    const down = async () => {
      throw new Error("ESPN 429");
    };
    const p = await openingPrice({ line: down, form: down, player: down }, { log: (m) => logs.push(m) })({ kind: "team_win", teamKey: "aston-villa" }, F);
    expect(p).toBe(5000);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatch(/team_win.*aston-villa\|leeds-united.*ESPN 429/);
    // A real price logs nothing.
    await openingPrice(sources(), { log: (m) => logs.push(m) })({ kind: "draw" }, F);
    expect(logs).toHaveLength(1);
  });

  it("broken_sources_open_at_even_money_instead_of_failing", async () => {
    const boom = async () => {
      throw new Error("down");
    };
    expect(await price({ kind: "team_win", teamKey: "aston-villa" }, { line: boom, form: boom, player: boom })).toBe(5000);
  });
});

describe("player data", () => {
  it("fpl_season_rates_for_premier_league_players", async () => {
    const boot = {
      teams: [{ id: 7, name: "Chelsea" }, { id: 2, name: "Aston Villa" }],
      elements: [
        { id: 1, team: 7, first_name: "Morgan", second_name: "Rogers", web_name: "Rogers", goals_scored: 6, expected_goals: "3.92", assists: 3, expected_assists: "2.16", minutes: 1330, status: "a", chance_of_playing_next_round: null },
        { id: 2, team: 7, first_name: "Cole", second_name: "Palmer", web_name: "Palmer", goals_scored: 9, expected_goals: "8.1", assists: 2, expected_assists: "3.0", minutes: 1200, status: "d", chance_of_playing_next_round: 50 },
        { id: 3, team: 2, first_name: "Ollie", second_name: "Watkins", web_name: "Watkins", goals_scored: 7, expected_goals: "7.5", assists: 1, expected_assists: "1.0", minutes: 1300, status: "i", chance_of_playing_next_round: null },
      ],
    };
    const fixtures = [
      ...Array.from({ length: 16 }, (_, i) => ({ id: i, team_h: 7, team_a: 2, finished: true })),
      { id: 99, team_h: 7, team_a: 2, finished: false },
    ];
    const fpl = new FplProvider(async (url) => (url.endsWith("/bootstrap-static/") ? boot : url.endsWith("/fixtures/") ? fixtures : undefined));
    expect(await fpl.seasonRates({ name: "Morgan Rogers", teamKey: "chelsea" }, "goals")).toEqual({ count: 6, expected: 3.92, minutes: 1330, teamGames: 16, availability: 1 });
    expect(await fpl.seasonRates({ name: "Palmer", teamKey: "chelsea" }, "assists")).toMatchObject({ count: 2, expected: 3, availability: 0.5 });
    expect(await fpl.seasonRates({ name: "Ollie Watkins", teamKey: "aston-villa" }, "goals")).toMatchObject({ availability: 0 });
    expect(await fpl.seasonRates({ name: "Nobody Here", teamKey: "chelsea" }, "goals")).toBeUndefined();
  });

  it("espn_recent_rates_for_other_players_and_stats", async () => {
    const games = [1, 2, 3, 4].map((i) => ({
      key: `barcelona|x${i}|2026-12-0${i}`, league: "esp.1", providerIds: { espn: `esp.1:${i}` },
      home: { key: "barcelona", name: "Barcelona" }, away: { key: `x${i}`, name: "X" },
      kickoffUtc: new Date(`2026-12-0${i}T20:00:00Z`), status: "finished" as const, score90: { home: 1, away: 0 },
    }));
    const row = (shots: number, minutes: number) => ({
      playerKey: "p", name: "Raphinha", teamKey: "barcelona", started: true, played: minutes > 0, minutes, goals: 0,
      penaltyGoals: 0, ownGoals: 0, assists: 0, yellow: 0, red: 0, shots, shotsOnTarget: 1, foulsCommitted: 0, foulsWon: 0, offsides: 0, saves: null,
    });
    const stats: Record<string, any> = {
      "esp.1:1": { players: [row(3, 90)], teams: [], events: [] },
      "esp.1:2": { players: [row(2, 80)], teams: [], events: [] },
      "esp.1:3": { players: [{ ...row(0, 0), shots: null }], teams: [], events: [] }, // unused sub: no stats at all
      "esp.1:4": { players: [row(4, 90)], teams: [], events: [] },
    };
    const src = { recentResults: async () => games, getMatchStats: async (id: string) => stats[id] ?? null };
    const r = await recentPlayerRates(src)(
      { kind: "player_stat", player: { name: "Raphinha", teamKey: "barcelona" }, stat: "shots", op: "gte", n: 3 },
      { ...F, league: "esp.1" },
    );
    expect(r).toEqual({ count: 9, minutes: 260, teamGames: 4 });
    // ESPN often leaves minutes out: the count per team match still prices the claim.
    expect(playerProb({ stat: "shots", op: "gte", n: 2 }, { count: 27, minutes: 0, teamGames: 10 })).toBeCloseTo(1 - Math.exp(-2.7) * 3.7, 3);
  });
});

describe("live price sources", () => {
  it("espn_match_line_reads_the_summary", async () => {
    const espn = new EspnProvider(async (url) =>
      url.includes("summary?event=401878737") ? { header: {}, pickcenter: [{ provider: { priority: 2 } }, { ...PICK, provider: { priority: 1 } }] } : undefined,
    );
    const line = await espn.matchLine("eng.1:401878737");
    expect(line!.home).toBeCloseTo(0.4184, 3);
    expect(await espn.matchLine("eng.1:1")).toBeUndefined();
  });

  it("premier_league_goals_use_fpl_and_everything_else_espn", async () => {
    const calls: string[] = [];
    const s = livePriceSources(
      {
        matchLine: async () => undefined,
        recentResults: async () => [],
        getMatchStats: async () => null,
      },
      { seasonRates: async () => (calls.push("fpl"), { count: 6, expected: 3.92, minutes: 1330, teamGames: 16, availability: 1 }) },
    );
    const goals = { kind: "player_stat", player: { name: "Morgan Rogers", teamKey: "chelsea" }, stat: "goals", op: "gte", n: 1 } as const;
    expect(await s.player(goals, F)).toMatchObject({ count: 6 });
    expect(await s.player({ ...goals, stat: "shots" }, F)).toBeUndefined(); // ESPN had nothing
    expect(await s.player(goals, { ...F, league: "esp.1" })).toBeUndefined();
    expect(calls).toEqual(["fpl"]);
  });
});
