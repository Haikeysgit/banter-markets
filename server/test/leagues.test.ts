import { describe, expect, it } from "vitest";

import { LEAGUES, leagueFor, sourceModeFor } from "../src/football/leagues.js";

describe("covered leagues", () => {
  it("lists exactly the leagues the free data covers this season", () => {
    expect(LEAGUES.map((l) => l.id)).toEqual(["eng.1", "esp.1", "ita.1", "ger.1", "fra.1", "uefa.champions"]);
    expect(LEAGUES.find((l) => l.id === "eng.1")).toMatchObject({ name: "Premier League", sources: ["espn", "fpl"] });
    expect(LEAGUES.every((l) => l.sources.includes("espn"))).toBe(true);
  });

  it("refuses leagues we do not cover", () => {
    expect(leagueFor("nga.1")).toBeUndefined(); // ESPN has no current-season NPFL data
    expect(leagueFor("eng.2")).toBeUndefined();
    expect(leagueFor("esp.1")?.name).toBe("La Liga");
  });

  it("source_mode_follows_league_and_stat", () => {
    // Premier League: both sources carry goals, cards, starts and saves.
    expect(sourceModeFor("eng.1", "goals")).toBe("dual");
    expect(sourceModeFor("eng.1", "yellow")).toBe("dual");
    expect(sourceModeFor("eng.1", "starts")).toBe("dual");
    // Only ESPN carries these, and FPL's assists follow fantasy rules.
    expect(sourceModeFor("eng.1", "corners")).toBe("single");
    expect(sourceModeFor("eng.1", "shots")).toBe("single");
    expect(sourceModeFor("eng.1", "assists")).toBe("single");
    // Every other league is ESPN only.
    expect(sourceModeFor("esp.1", "goals")).toBe("single");
    expect(sourceModeFor("nga.1", "goals")).toBeUndefined();
  });
});
