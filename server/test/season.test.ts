// Season-long markets (owner, 2026-12-21): "Arsenal will win the league", top four, relegation,
// "finish above", and the Champions League winner. They settle the moment the table makes the
// answer certain, or from the final table; they open at a price from a simulation of the rest
// of the season.
import { describe, expect, it } from "vitest";

import { cupChance, decideCup, decideLeague, simulateLeague, type CupTeam, type SeasonSpec, type TableRow } from "../src/season/model.js";

/** A small league of 6 teams, each playing the others twice: 10 games a team. */
function table(rows: [string, number, number, number, number][]): TableRow[] {
  return rows.map(([teamKey, played, points, gf, ga], i) => ({ teamKey, name: teamKey, played, points, gf, ga, rank: i + 1 }));
}
const SIX = ["a", "b", "c", "d", "e", "f"];
const spec = (outcome: SeasonSpec["outcome"], teamKey: string, otherKey?: string): SeasonSpec => ({ kind: "season", league: "eng.1", outcome, teamKey, ...(otherKey ? { otherKey } : {}) });
/** Every remaining pairing among `teams`, once. */
const roundRobin = (teams: string[]) => teams.flatMap((h, i) => teams.slice(i + 1).map((a) => ({ home: h, away: a })));

describe("deciding a league market", () => {
  it("champion_is_yes_once_nobody_can_catch_them", () => {
    // a has 25 with 1 game left each; b can reach at most 18 + 3 = 21.
    const t = table([["a", 9, 25, 20, 5], ["b", 9, 18, 15, 8], ["c", 9, 14, 10, 10], ["d", 9, 10, 9, 12], ["e", 9, 8, 7, 15], ["f", 9, 4, 4, 20]]);
    const left = [{ home: "a", away: "f" }, { home: "b", away: "e" }, { home: "c", away: "d" }];
    expect(decideLeague(spec("champion", "a"), t, left, { relegation: 1 })).toBe("yes");
    expect(decideLeague(spec("champion", "b"), t, left, { relegation: 1 })).toBe("no");
  });

  it("a_possible_tie_on_points_stays_open", () => {
    // b can reach exactly a's points: tiebreakers decide, so it isn't settled yet.
    const t = table([["a", 9, 21, 20, 5], ["b", 9, 18, 15, 8], ["c", 9, 14, 10, 10], ["d", 9, 10, 9, 12], ["e", 9, 8, 7, 15], ["f", 9, 4, 4, 20]]);
    const left = [{ home: "a", away: "f" }, { home: "b", away: "e" }, { home: "c", away: "d" }];
    expect(decideLeague(spec("champion", "a"), t, left, { relegation: 1 })).toBe("unknown");
  });

  it("top_four_relegation_and_finish_above_use_the_same_reach_test", () => {
    const t = table([["a", 9, 25, 20, 5], ["b", 9, 22, 15, 8], ["c", 9, 20, 10, 10], ["d", 9, 19, 9, 12], ["e", 9, 8, 7, 15], ["f", 9, 3, 4, 20]]);
    const left = [{ home: "a", away: "f" }, { home: "b", away: "e" }, { home: "c", away: "d" }];
    const opts = { top: 4, relegation: 1 };
    expect(decideLeague(spec("top4", "d"), t, left, opts)).toBe("yes"); // e can reach 11 at most
    expect(decideLeague(spec("top4", "e"), t, left, opts)).toBe("no");
    expect(decideLeague(spec("relegated", "f"), t, left, opts)).toBe("yes"); // f's best is 6, e has 8
    expect(decideLeague(spec("relegated", "e"), t, left, opts)).toBe("no");
    expect(decideLeague(spec("above", "c", "d"), t, left, opts)).toBe("unknown"); // 20 v 19, both play
    expect(decideLeague(spec("above", "e", "a"), t, left, opts)).toBe("no");
  });

  it("final_table_settles_by_official_rank", () => {
    // Level on points at the end: the table's own order (goal difference, head to head...) decides.
    const t = table([["b", 10, 24, 20, 9], ["a", 10, 24, 18, 9], ["c", 10, 14, 10, 10], ["d", 10, 10, 9, 12], ["e", 10, 8, 7, 15], ["f", 10, 4, 4, 20]]);
    const opts = { relegation: 1 };
    expect(decideLeague(spec("champion", "b"), t, [], opts)).toBe("yes");
    expect(decideLeague(spec("champion", "a"), t, [], opts)).toBe("no");
    expect(decideLeague(spec("above", "a", "b"), t, [], opts)).toBe("no");
    expect(decideLeague(spec("relegated", "f"), t, [], opts)).toBe("yes");
  });

  it("a_table_that_lags_the_fixtures_never_settles", () => {
    // No fixtures left, but the table still shows a game unplayed: wait for the data.
    const t = table([["a", 10, 24, 20, 9], ["b", 9, 21, 18, 9], ["c", 10, 14, 10, 10], ["d", 10, 10, 9, 12], ["e", 10, 8, 7, 15], ["f", 9, 4, 4, 20]]);
    expect(decideLeague(spec("champion", "b"), t, [], { relegation: 1, gamesPerTeam: 10 })).toBe("unknown");
  });

  it("unknown_team_never_settles", () => {
    const t = table([["a", 10, 24, 20, 9], ["b", 10, 21, 18, 9]]);
    expect(decideLeague(spec("champion", "zz"), t, [], { relegation: 1 })).toBe("unknown");
  });
});

describe("pricing a league market", () => {
  const mid = table(SIX.map((k, i) => [k, 5, 15 - i * 3, 12 - i, 4 + i] as [string, number, number, number, number]));
  const left = [...roundRobin(SIX), ...roundRobin(SIX)].slice(0, 15);

  it("leader_is_favourite_and_probabilities_add_up", () => {
    const champs = SIX.map((k) => simulateLeague(spec("champion", k), mid, left, { runs: 4000, seed: 7, relegation: 1 }));
    expect(champs[0]).toBeGreaterThan(champs[1]);
    expect(champs[1]).toBeGreaterThan(champs[5]);
    expect(champs.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 5);
    const releg = SIX.map((k) => simulateLeague(spec("relegated", k), mid, left, { runs: 4000, seed: 7, relegation: 1 }));
    expect(releg.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 5);
    expect(releg[5]).toBeGreaterThan(releg[0]);
  });

  it("a_decided_race_simulates_to_certainty", () => {
    const t = table([["a", 9, 25, 20, 5], ["b", 9, 18, 15, 8], ["c", 9, 14, 10, 10], ["d", 9, 10, 9, 12], ["e", 9, 8, 7, 15], ["f", 9, 4, 4, 20]]);
    const l = [{ home: "a", away: "f" }, { home: "b", away: "e" }, { home: "c", away: "d" }];
    expect(simulateLeague(spec("champion", "a"), t, l, { runs: 500, seed: 1, relegation: 1 })).toBe(1);
  });

  it("same_seed_same_price", () => {
    const o = { runs: 2000, seed: 42, relegation: 1 };
    expect(simulateLeague(spec("top4", "c"), mid, left, o)).toBe(simulateLeague(spec("top4", "c"), mid, left, o));
  });
});

describe("Champions League winner", () => {
  it("cup_market_settles_when_won_or_knocked_out", () => {
    expect(decideCup("won")).toBe("yes");
    expect(decideCup("out")).toBe("no");
    expect(decideCup("alive")).toBe("unknown");
  });

  it("stronger_sides_are_likelier_and_knocked_out_sides_have_no_chance", () => {
    const teams: CupTeam[] = [
      { teamKey: "strong", gfPerGame: 2.6, gaPerGame: 0.7, alive: true },
      { teamKey: "mid", gfPerGame: 1.6, gaPerGame: 1.2, alive: true },
      { teamKey: "weak", gfPerGame: 0.9, gaPerGame: 1.9, alive: true },
      { teamKey: "gone", gfPerGame: 2.5, gaPerGame: 0.8, alive: false },
    ];
    const p = (k: string) => cupChance(k, teams, 4);
    expect(p("strong")).toBeGreaterThan(p("mid"));
    expect(p("mid")).toBeGreaterThan(p("weak"));
    expect(p("gone")).toBe(0);
    expect(p("strong") + p("mid") + p("weak")).toBeCloseTo(1, 9);
    expect(p("nobody")).toBe(0);
  });
});
