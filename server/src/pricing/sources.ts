// Where opening prices come from in the running server: ESPN for bookmaker lines and recent
// matches everywhere, FPL's season figures (with expected goals) for Premier League goals and
// assists, where they beat a ten-match count.
import { recentOutcomes, recentPlayerRates, type RecentSource } from "../football/history.js";
import type { PlayerRef } from "../resolver/rules.js";
import type { MatchLine } from "./bookmaker.js";
import { openingPrice, type PriceSources } from "./opening.js";
import type { PlayerRates } from "./player.js";

export type LineSource = RecentSource & { matchLine(providerId: string): Promise<MatchLine | undefined> };
export type SeasonSource = { seasonRates(ref: PlayerRef, stat: "goals" | "assists"): Promise<PlayerRates | undefined> };

export function livePriceSources(espn: LineSource, fpl?: SeasonSource): PriceSources {
  const recent = recentPlayerRates(espn);
  return {
    line: (f) => espn.matchLine(f.providerIds.espn),
    form: recentOutcomes(espn),
    player: async (spec, f) => {
      if (fpl && f.league === "eng.1" && (spec.stat === "goals" || spec.stat === "assists")) {
        const season = await fpl.seasonRates(spec.player, spec.stat).catch(() => undefined);
        if (season) return season;
      }
      return recent(spec, f);
    },
  };
}

/** The opening price function the draft uses. */
export const livePrice = (espn: LineSource, fpl?: SeasonSource, log: (msg: string) => void = console.warn) => openingPrice(livePriceSources(espn, fpl), { log });
