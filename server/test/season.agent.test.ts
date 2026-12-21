// BanterAI and season-long claims: "Arsenal will win the league" becomes a season market, never
// a market on Arsenal's next match.
import { describe, expect, it } from "vitest";

import { draftMarket, type DraftOutcome } from "../src/agent/draft.js";
import { fallbackParse } from "../src/agent/fallback.js";
import type { SeasonDeps } from "../src/agent/seasonDraft.js";
import type { SeasonSubject } from "../src/resolver/rules.js";
import type { CupStatus, TableRow } from "../src/season/model.js";
import { NOW, TZ, draftDeps } from "./agentFixtures.js";

const claimOf = (text: string) => {
  const r = fallbackParse(text);
  if (!r || !("claim" in r)) throw new Error(`no claim from "${text}": ${JSON.stringify(r)}`);
  return r.claim;
};

describe("season claims in chat", () => {
  it("season_phrases_parse_as_season_claims", () => {
    expect(claimOf("Arsenal will win the Premier League")).toEqual({ kind: "season", team: "Arsenal", outcome: "champion", competition: "Premier League" });
    expect(claimOf("PSG will win the Champions League")).toEqual({ kind: "season", team: "PSG", outcome: "champion", competition: "Champions League" });
    expect(claimOf("Arsenal will win the league this season")).toEqual({ kind: "season", team: "Arsenal", outcome: "champion", competition: "league" });
    expect(claimOf("Barca go win La Liga")).toEqual({ kind: "season", team: "Barca", outcome: "champion", competition: "La Liga" });
    expect(claimOf("Chelsea will finish top four")).toEqual({ kind: "season", team: "Chelsea", outcome: "top4" });
    expect(claimOf("Chelsea will make the top 4")).toEqual({ kind: "season", team: "Chelsea", outcome: "top4" });
    expect(claimOf("Man United will get relegated")).toEqual({ kind: "season", team: "Man United", outcome: "relegated" });
    expect(claimOf("Leeds will go down")).toEqual({ kind: "season", team: "Leeds", outcome: "relegated" });
    expect(claimOf("Arsenal will finish above Spurs")).toEqual({ kind: "season", team: "Arsenal", outcome: "above", opponent: "Spurs" });
    // Match claims are untouched.
    expect(claimOf("Arsenal will beat Chelsea")).toEqual({ kind: "team_win", team: "Arsenal", opponent: "Chelsea" });
  });
});

const row = (teamKey: string, name: string, rank: number, played: number, points: number, gf: number, ga: number): TableRow => ({ teamKey, name, rank, played, points, gf, ga });
const EPL = [
  row("arsenal", "Arsenal", 1, 16, 37, 28, 14),
  row("chelsea", "Chelsea", 2, 16, 33, 30, 18),
  row("tottenham-hotspur", "Tottenham Hotspur", 3, 16, 25, 22, 20),
  row("liverpool", "Liverpool", 4, 16, 24, 25, 19),
  row("everton", "Everton", 5, 16, 15, 15, 22),
  row("manchester-united", "Manchester United", 6, 16, 11, 12, 30),
];
const UCL = [row("paris-saint-germain", "Paris Saint-Germain", 1, 6, 16, 18, 4), row("arsenal", "Arsenal", 9, 6, 11, 11, 8)];
// One more game between every pair.
const left = EPL.flatMap((h, i) => EPL.slice(i + 1).map((a) => ({ home: h.teamKey, away: a.teamKey })));

function seasonDeps(over: Partial<SeasonDeps> = {}, cup: Record<string, CupStatus> = { "paris-saint-germain": "alive", arsenal: "alive" }): SeasonDeps {
  return {
    table: async (l) => (l === "eng.1" ? EPL : l === "uefa.champions" ? UCL : []),
    remaining: async (l) => (l === "eng.1" ? left : []),
    closeAt: async (l) => new Date(l === "eng.1" ? "2027-05-30T15:00:00Z" : "2027-07-01T03:59:00Z"),
    year: async () => ({ year: 2026, label: "2026-27" }),
    cupStatus: async (k) => cup[k],
    cupTeams: async () => UCL.map((r) => ({ teamKey: r.teamKey, gfPerGame: r.gf / r.played, gaPerGame: r.ga / r.played, alive: true })),
    cupRoundsLeft: async () => 5,
    ...over,
  };
}
const ctx = { userTz: TZ, nowUtc: NOW, circleId: "c1", creatorId: "u1" };
const draft = async (text: string, season = seasonDeps()) => draftMarket(claimOf(text), ctx, draftDeps({ season }));
const drafted = (o: DraftOutcome) => {
  if (!("draft" in o)) throw new Error(`expected a draft, got ${JSON.stringify(o)}`);
  return o.draft;
};

describe("season markets drafted", () => {
  it("league_title_market", async () => {
    const d = drafted(await draft("Arsenal will win the Premier League"));
    expect(d.question).toBe("Will Arsenal win the Premier League 2026-27?");
    expect(d.kind).toBe("season");
    expect(d.closeAt.toISOString()).toBe("2027-05-30T15:00:00.000Z");
    expect(d.sourceMode).toBe("single");
    expect(d.subject).toEqual({ season: { league: "eng.1", year: 2026, label: "2026-27" }, spec: { kind: "season", league: "eng.1", outcome: "champion", teamKey: "arsenal" } } satisfies SeasonSubject);
    expect(d.ruleText).toMatch(/finish 1st in the final 2026-27 Premier League table/);
    expect(d.p0Bps).toBeGreaterThan(5000); // four points clear with five games left
    expect(d.p0Bps).toBeLessThanOrEqual(9000);
  });

  it("league_names_read_naturally", async () => {
    const liga = [row("barcelona", "Barcelona", 1, 16, 40, 40, 10), row("real-madrid", "Real Madrid", 2, 16, 36, 35, 12), row("sevilla", "Sevilla", 3, 16, 20, 15, 20)];
    const s = seasonDeps({
      table: async (l) => (l === "esp.1" ? liga : []),
      remaining: async (l) => (l === "esp.1" ? [{ home: "barcelona", away: "real-madrid" }, { home: "sevilla", away: "barcelona" }, { home: "real-madrid", away: "sevilla" }] : []),
    });
    expect(drafted(await draft("Barca go win La Liga", s)).question).toBe("Will Barcelona win La Liga 2026-27?");
    expect(drafted(await draft("Barcelona will finish above Real Madrid", s)).question).toBe("Will Barcelona finish above Real Madrid in La Liga?");
  });

  it("the_league_means_the_teams_own_league", async () => {
    const d = drafted(await draft("Arsenal will win the league this season"));
    expect((d.subject as SeasonSubject).season.league).toBe("eng.1");
  });

  it("top_four_relegation_and_finish_above", async () => {
    expect(drafted(await draft("Spurs will finish top four")).question).toBe("Will Tottenham Hotspur finish in the Premier League top four?");
    const down = drafted(await draft("Man United will get relegated"));
    expect(down.question).toBe("Will Manchester United be relegated from the Premier League?");
    expect(down.ruleText).not.toMatch(/play-off/); // the Premier League has none
    const above = drafted(await draft("Arsenal will finish above Chelsea"));
    expect(above.question).toBe("Will Arsenal finish above Chelsea in the Premier League?");
    expect((above.subject as SeasonSubject).spec).toEqual({ kind: "season", league: "eng.1", outcome: "above", teamKey: "arsenal", otherKey: "chelsea" });
  });

  it("champions_league_winner_market", async () => {
    const d = drafted(await draft("PSG will win the Champions League"));
    expect(d.question).toBe("Will Paris Saint-Germain win the Champions League 2026-27?");
    expect(d.ruleText).toMatch(/extra time and penalties count/i);
    expect((d.subject as SeasonSubject).spec).toEqual({ kind: "season", league: "uefa.champions", outcome: "champion", teamKey: "paris-saint-germain" });
  });

  it("refuses_what_cant_be_a_fair_market", async () => {
    // Already decided: four points clear, nothing left to play.
    const done = seasonDeps({ remaining: async () => [], table: async () => EPL.map((r) => ({ ...r, played: 10 })) });
    expect(await draft("Arsenal will win the Premier League", done)).toEqual({ refuse: expect.stringMatching(/already settled/i) });
    expect(await draft("Arsenal will win the Champions League", seasonDeps({}, { arsenal: "out" }))).toEqual({ refuse: expect.stringMatching(/out of the Champions League/i) });
    expect(await draft("Arsenal will finish top four", seasonDeps({ table: async () => [] }))).toEqual({ refuse: expect.stringMatching(/league table/i) });
    expect(await draft("Arsenal will finish above Real Madrid")).toEqual({ refuse: expect.stringMatching(/same league/i) });
  });

  it("without_season_data_it_says_so", async () => {
    const o = await draftMarket(claimOf("Arsenal will win the Premier League"), ctx, draftDeps());
    expect(o).toEqual({ refuse: expect.stringMatching(/season/i) });
  });
});
