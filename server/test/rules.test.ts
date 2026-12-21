import { describe, expect, it } from "vitest";

import { EspnProvider } from "../src/football/espn.js";
import { FplProvider } from "../src/football/fpl.js";
import { replayFetch } from "../src/football/replayProvider.js";
import type { Fixture, MatchStats } from "../src/football/types.js";
import { settle, type MarketSpec } from "../src/resolver/rules.js";

// Every case below is a real 2026-27 Premier League match recorded from ESPN and FPL.
const fetchJson = replayFetch("../fixtures/replay");
const espn = new EspnProvider(fetchJson, ["eng.1"]);
const fpl = new FplProvider(fetchJson);
const RANGE = [new Date("2026-12-05T00:00:00Z"), new Date("2026-12-14T23:59:59Z")] as const;

async function match(prefix: string, source: "espn" | "fpl" = "espn"): Promise<{ f: Fixture; m: MatchStats }> {
  const p = source === "espn" ? espn : fpl;
  const f = (await p.getFixtures(...RANGE)).find((x) => x.key.startsWith(prefix));
  if (!f) throw new Error(`no recorded match ${prefix}`);
  return { f, m: (await p.getMatchStats(f.providerIds[source]))! };
}

async function outcome(prefix: string, spec: MarketSpec, source: "espn" | "fpl" = "espn") {
  const { f, m } = await match(prefix, source);
  return settle(spec, f, m);
}

const p = (name: string, teamKey: string) => ({ name, teamKey });
const ARS_BOU = "arsenal|bournemouth|";

describe("team markets", () => {
  it("team_win", async () => {
    expect(await outcome(ARS_BOU, { kind: "team_win", teamKey: "arsenal" })).toBe("yes");
    expect(await outcome(ARS_BOU, { kind: "team_win", teamKey: "bournemouth" })).toBe("no");
    expect(await outcome("liverpool|leeds-united|", { kind: "team_win", teamKey: "liverpool" })).toBe("no"); // a draw is NO
  });

  it("draw", async () => {
    expect(await outcome("liverpool|leeds-united|", { kind: "draw" })).toBe("yes");
    expect(await outcome(ARS_BOU, { kind: "draw" })).toBe("no");
  });

  it("scoreline", async () => {
    expect(await outcome(ARS_BOU, { kind: "scoreline", home: 4, away: 1 })).toBe("yes");
    expect(await outcome(ARS_BOU, { kind: "scoreline", home: 3, away: 1 })).toBe("no");
  });

  it("total_goals", async () => {
    expect(await outcome("coventry-city|aston-villa|", { kind: "total_goals", op: "gte", n: 3 })).toBe("yes"); // 0-6
    expect(await outcome("nottingham-forest|brighton|", { kind: "total_goals", op: "gte", n: 1 })).toBe("no"); // 0-0
    expect(await outcome("nottingham-forest|brighton|", { kind: "total_goals", op: "eq", n: 0 })).toBe("yes");
  });

  it("both_teams_score", async () => {
    expect(await outcome("everton|fulham|", { kind: "both_teams_score" })).toBe("yes"); // 2-2
    expect(await outcome("chelsea|liverpool|", { kind: "both_teams_score" })).toBe("no"); // 3-0
  });

  it("clean_sheet", async () => {
    expect(await outcome("chelsea|liverpool|", { kind: "clean_sheet", teamKey: "chelsea" })).toBe("yes");
    expect(await outcome("chelsea|liverpool|", { kind: "clean_sheet", teamKey: "liverpool" })).toBe("no");
  });

  it("team_stat_corners_and_shots", async () => {
    expect(await outcome("bournemouth|hull-city|", { kind: "team_stat", teamKey: "bournemouth", stat: "corners", op: "gte", n: 10 })).toBe("yes"); // 13
    expect(await outcome("aston-villa|crystal-palace|", { kind: "team_stat", teamKey: "crystal-palace", stat: "corners", op: "gte", n: 1 })).toBe("no"); // 0
    expect(await outcome("chelsea|liverpool|", { kind: "team_stat", teamKey: "both", stat: "shots", op: "gte", n: 30 })).toBe("yes"); // 23 + 9
  });

  it("team_stat_the_source_lacks_is_unknown", async () => {
    // FPL carries no corners: that source cannot settle it.
    expect(await outcome("bournemouth|hull-city|", { kind: "team_stat", teamKey: "bournemouth", stat: "corners", op: "gte", n: 10 }, "fpl")).toBe("unknown");
  });

  it("half_time_result", async () => {
    // Arsenal 1-1 Bournemouth at half time (Havertz 9', Hill 32'), 4-1 at full time.
    expect(await outcome(ARS_BOU, { kind: "half_time", result: "draw" })).toBe("yes");
    expect(await outcome(ARS_BOU, { kind: "half_time", result: "arsenal" })).toBe("no");
  });
});

describe("player markets", () => {
  it("player_scores", async () => {
    expect(await outcome(ARS_BOU, { kind: "player_stat", player: p("Martin Ødegaard", "arsenal"), stat: "goals", op: "gte", n: 1 })).toBe("yes");
    expect(await outcome(ARS_BOU, { kind: "player_stat", player: p("Bukayo Saka", "arsenal"), stat: "goals", op: "gte", n: 1 })).not.toBe("yes");
  });

  it("player_scores_n", async () => {
    expect(await outcome(ARS_BOU, { kind: "player_stat", player: p("Martin Ødegaard", "arsenal"), stat: "goals", op: "gte", n: 2 })).toBe("yes");
    expect(await outcome(ARS_BOU, { kind: "player_stat", player: p("Martin Ødegaard", "arsenal"), stat: "goals", op: "gte", n: 3 })).toBe("no");
  });

  it("penalty_counts", async () => {
    // Havertz's only goal was a penalty.
    expect(await outcome(ARS_BOU, { kind: "player_stat", player: p("Kai Havertz", "arsenal"), stat: "goals", op: "gte", n: 1 })).toBe("yes");
  });

  it("own_goal_does_not_count_for_player", async () => {
    // Kinsky (Spurs) put through his own net at Hull: that is not "Kinsky scores".
    expect(await outcome("hull-city|tottenham-hotspur|", { kind: "player_stat", player: p("Antonín Kinsky", "tottenham-hotspur"), stat: "goals", op: "gte", n: 1 })).toBe("no");
  });

  it("player_assists", async () => {
    expect(await outcome(ARS_BOU, { kind: "player_stat", player: p("Christos Tzolis", "arsenal"), stat: "assists", op: "gte", n: 1 })).toBe("yes");
    expect(await outcome(ARS_BOU, { kind: "player_stat", player: p("Martin Ødegaard", "arsenal"), stat: "assists", op: "gte", n: 1 })).toBe("no");
  });

  it("player_carded", async () => {
    expect(await outcome("chelsea|liverpool|", { kind: "player_stat", player: p("Bradley Barcola", "liverpool"), stat: "booked", op: "gte", n: 1 })).toBe("yes"); // sent off
    expect(await outcome(ARS_BOU, { kind: "player_stat", player: p("Martin Ødegaard", "arsenal"), stat: "booked", op: "gte", n: 1 })).toBe("no");
  });

  it("player_starts", async () => {
    expect(await outcome(ARS_BOU, { kind: "player_starts", player: p("Martin Ødegaard", "arsenal") })).toBe("yes");
    expect(await outcome(ARS_BOU, { kind: "player_starts", player: p("Mikel Merino", "arsenal") })).toBe("no"); // on the bench
  });

  it("unused_sub_player_market_voids", async () => {
    // Merino sat on the bench all match: a "Merino scores" market refunds everyone.
    expect(await outcome(ARS_BOU, { kind: "player_stat", player: p("Mikel Merino", "arsenal"), stat: "goals", op: "gte", n: 1 })).toBe("void");
  });

  it("unknown_player_is_unknown_not_a_guess", async () => {
    expect(await outcome(ARS_BOU, { kind: "player_stat", player: p("Nobody Atall", "arsenal"), stat: "goals", op: "gte", n: 1 })).toBe("unknown");
  });

  it("player_stat_from_fpl_agrees", async () => {
    expect(await outcome(ARS_BOU, { kind: "player_stat", player: p("Martin Ødegaard", "arsenal"), stat: "goals", op: "gte", n: 2 }, "fpl")).toBe("yes");
    expect(await outcome(ARS_BOU, { kind: "player_stat", player: p("Martin Ødegaard", "arsenal"), stat: "shots", op: "gte", n: 1 }, "fpl")).toBe("unknown");
  });

  it("player_settles_under_either_sources_spelling", async () => {
    // ESPN "Bruno Fernandes" is FPL "Bruno Borges Fernandes": both sources must answer.
    let prefix = "";
    for (const f of await espn.getFixtures(...RANGE)) {
      if (f.home.key !== "manchester-united" && f.away.key !== "manchester-united") continue;
      if ((await espn.getPlayerStats(f.providerIds.espn))!.some((x) => x.name === "Bruno Fernandes" && x.played)) prefix = f.key.slice(0, f.key.lastIndexOf("|") + 1);
    }
    expect(prefix).not.toBe("");
    const spec: MarketSpec = { kind: "player_stat", player: p("Bruno Fernandes", "manchester-united"), stat: "goals", op: "gte", n: 0 };
    const a = await outcome(prefix, spec, "espn");
    expect(a).toBe("yes");
    expect(await outcome(prefix, spec, "fpl")).toBe(a);
  });

  it("first_scorer_skips_own_goals", async () => {
    expect(await outcome(ARS_BOU, { kind: "first_scorer", player: p("Kai Havertz", "arsenal") })).toBe("yes");
    expect(await outcome(ARS_BOU, { kind: "first_scorer", player: p("Martin Ødegaard", "arsenal") })).toBe("no");
    // Hull's first goal was Kinsky's own goal; the first real scorer was McBurnie (penalty).
    expect(await outcome("hull-city|tottenham-hotspur|", { kind: "first_scorer", player: p("Oliver McBurnie", "hull-city") })).toBe("yes");
    expect(await outcome("liverpool|leeds-united|", { kind: "first_scorer", player: p("Mohamed Salah", "liverpool") })).not.toBe("yes"); // 0-0
  });

  it("goal_before_minute", async () => {
    expect(await outcome("ipswich-town|newcastle-united|", { kind: "goal_before", minute: 10 })).toBe("yes"); // 1st minute
    expect(await outcome("liverpool|leeds-united|", { kind: "goal_before", minute: 90 })).toBe("no");
    // Arsenal's first goal was Havertz's 9th-minute penalty: a goal in minute 9 is not "before 9'".
    expect(await outcome(ARS_BOU, { kind: "goal_before", minute: 9 })).toBe("no");
    expect(await outcome(ARS_BOU, { kind: "goal_before", minute: 10 })).toBe("yes");
  });
});

describe("void and unknown", () => {
  it("postponed_or_abandoned_voids_everything", async () => {
    const { f, m } = await match(ARS_BOU);
    for (const status of ["postponed", "abandoned"] as const) {
      expect(settle({ kind: "team_win", teamKey: "arsenal" }, { ...f, status }, m)).toBe("void");
      expect(settle({ kind: "player_stat", player: p("Martin Ødegaard", "arsenal"), stat: "goals", op: "gte", n: 1 }, { ...f, status }, m)).toBe("void");
    }
  });

  it("unfinished_or_missing_data_is_unknown", async () => {
    const { f, m } = await match(ARS_BOU);
    expect(settle({ kind: "team_win", teamKey: "arsenal" }, { ...f, status: "live" }, m)).toBe("unknown");
    expect(settle({ kind: "player_stat", player: p("Martin Ødegaard", "arsenal"), stat: "goals", op: "gte", n: 1 }, f, null)).toBe("unknown");
  });

  it("events_that_dont_add_up_to_the_score_are_unknown", async () => {
    // Drop one of the five goals: the first-scorer and goal-time markets can't trust the rest.
    const { f, m } = await match(ARS_BOU);
    const missing: MatchStats = { ...m, events: m.events!.filter((e) => !(e.type === "penalty_goal" && e.playerName === "Kai Havertz")) };
    expect(settle({ kind: "first_scorer", player: p("Martin Ødegaard", "arsenal") }, f, missing)).toBe("unknown");
    expect(settle({ kind: "goal_before", minute: 20 }, f, missing)).toBe("unknown");
    expect(settle({ kind: "half_time", result: "draw" }, f, missing)).toBe("unknown");
  });

  it("team_not_in_the_match_is_unknown", async () => {
    expect(await outcome(ARS_BOU, { kind: "team_win", teamKey: "chelsea" })).toBe("unknown");
    expect(await outcome(ARS_BOU, { kind: "clean_sheet", teamKey: "chelsea" })).toBe("unknown");
    expect(await outcome(ARS_BOU, { kind: "half_time", result: "chelsea" })).toBe("unknown");
  });

  it("two_players_with_the_same_name_is_unknown", async () => {
    const { f, m } = await match(ARS_BOU);
    const ode = m.players.find((x) => x.name === "Martin Ødegaard")!;
    const twins: MatchStats = { ...m, players: [...m.players, { ...ode, playerKey: "arsenal:martin-odegaard-2", goals: 0 }] };
    expect(settle({ kind: "player_stat", player: p("Martin Ødegaard", "arsenal"), stat: "goals", op: "gte", n: 1 }, f, twins)).toBe("unknown");
  });

  it("extra_time_goal_ignored", async () => {
    // A cup tie that went to extra time: Ødegaard's third goal came in the 105th minute.
    const { f, m } = await match(ARS_BOU);
    const et: Fixture = { ...f, wentToExtraTime: true };
    const events = [...m.events!, { minute: 105, period: 3, type: "goal" as const, teamKey: "arsenal", playerName: "Martin Ødegaard" }];
    const players = m.players.map((x) => (x.name === "Martin Ødegaard" ? { ...x, goals: 3 } : x));
    const data: MatchStats = { ...m, players, events };
    expect(settle({ kind: "player_stat", player: p("Martin Ødegaard", "arsenal"), stat: "goals", op: "gte", n: 3 }, et, data)).toBe("no");
    expect(settle({ kind: "player_stat", player: p("Martin Ødegaard", "arsenal"), stat: "goals", op: "gte", n: 2 }, et, data)).toBe("yes");
    // Shots can't be split by period, so an extra-time match can't settle them.
    expect(settle({ kind: "player_stat", player: p("Martin Ødegaard", "arsenal"), stat: "shots", op: "gte", n: 1 }, et, data)).toBe("unknown");
    expect(settle({ kind: "goal_before", minute: 120 }, { ...et, score90: { home: 0, away: 0 } }, { ...data, events: [{ minute: 105, period: 3, type: "goal", teamKey: "arsenal" }] })).toBe("no");
  });
});
