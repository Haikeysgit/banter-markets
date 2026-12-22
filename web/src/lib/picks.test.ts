import { expect, it } from "vitest";

import type { MarketCard } from "./api";
import { homePicks } from "./picks";

const m = (id: string, kind: string, question = "", status = "open") => ({ id, kind, question, status }) as MarketCard;

it("home_leads_with_a_scorer_then_the_relegation_argument", () => {
  const all = [m("1", "team_win"), m("2", "player_stat", "", "resolved_yes"), m("3", "season", "Will Arsenal win the Premier League 2026-27?"), m("4", "player_stat"), m("5", "season", "Will Manchester United be relegated from the Premier League?")];
  expect(homePicks(all).map((x) => x.id)).toEqual(["4", "5"]);
});

it("home_fills_up_with_whatever_is_open", () => {
  expect(homePicks([m("1", "team_win"), m("2", "total_goals"), m("3", "team_win")]).map((x) => x.id)).toEqual(["1", "2"]);
  expect(homePicks([m("1", "team_win"), m("2", "player_stat")]).map((x) => x.id)).toEqual(["2", "1"]);
  expect(homePicks([])).toEqual([]);
});
