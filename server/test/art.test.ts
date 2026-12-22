// Pictures on market cards: the player's face for player markets, club badges for the rest.
import { describe, expect, it } from "vitest";

import { artFor, rememberPhotos } from "../src/football/art.js";
import type { MarketSpec, MarketSubject } from "../src/resolver/rules.js";

const on = (spec: MarketSpec, key = "arsenal|chelsea|2026-12-26"): MarketSubject => ({ fixture: { key, league: "eng.1", providerIds: {}, kickoffUtc: "2026-12-26T15:00:00Z" }, spec });

describe("market pictures", () => {
  it("a_player_market_shows_the_player", () => {
    rememberPhotos([
      { name: "Bukayo Saka", shortName: "Saka", teamKey: "arsenal", photo: "223340" },
      { name: "Bukayo Saka", shortName: "Saka", teamKey: "chelsea", photo: "1" }, // same name elsewhere
    ]);
    const art = artFor(on({ kind: "player_plays", player: { name: "Bukayo Saka", teamKey: "arsenal" } }));
    expect(art.face?.url).toMatch(/\/223340\.png$/);
    expect(art.badges.map((b) => b.name)).toEqual(["Arsenal"]);
  });

  it("a_player_without_a_photo_falls_back_to_the_club", () => {
    const art = artFor(on({ kind: "first_scorer", player: { name: "Lamine Yamal", teamKey: "barcelona" } }, "barcelona|real-madrid|2026-12-26"));
    expect(art.face).toBeUndefined();
    expect(art.badges[0]).toMatchObject({ name: "Barcelona", url: expect.stringContaining("/83.png") });
  });

  it("match_markets_show_both_clubs_and_season_markets_theirs", () => {
    expect(artFor(on({ kind: "both_teams_score" })).badges.map((b) => b.name)).toEqual(["Arsenal", "Chelsea"]);
    const season = (s: object) => artFor({ season: { league: "eng.1", year: 2026, label: "2026-27" }, spec: { kind: "season", league: "eng.1", ...s } } as MarketSubject);
    expect(season({ outcome: "champion", teamKey: "arsenal" }).badges).toHaveLength(1);
    expect(season({ outcome: "above", teamKey: "arsenal", otherKey: "chelsea" }).badges).toHaveLength(2);
  });

  it("an_unknown_club_still_has_a_name_to_show", () => {
    expect(artFor(on({ kind: "draw" }, "enyimba|arsenal|2026-12-26")).badges[0]).toEqual({ name: expect.any(String) });
    expect(artFor(undefined)).toEqual({ badges: [] });
    expect(artFor({} as MarketSubject)).toEqual({ badges: [] }); // very old or test rows
  });
});
