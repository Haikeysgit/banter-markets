// The leagues Banter Markets covers, and which sources settle each stat (spec, "Any settleable
// football claim"). Anything not listed here is refused with a clear message, never guessed.

export type SourceId = "espn" | "fpl";

export type League = { id: string; name: string; country: string; sources: SourceId[] };

export const LEAGUES: League[] = [
  { id: "eng.1", name: "Premier League", country: "England", sources: ["espn", "fpl"] },
  { id: "esp.1", name: "La Liga", country: "Spain", sources: ["espn"] },
  { id: "ita.1", name: "Serie A", country: "Italy", sources: ["espn"] },
  { id: "ger.1", name: "Bundesliga", country: "Germany", sources: ["espn"] },
  { id: "fra.1", name: "Ligue 1", country: "France", sources: ["espn"] },
  { id: "uefa.champions", name: "Champions League", country: "Europe", sources: ["espn"] },
];

export type Stat =
  | "goals" | "own_goals" | "scoreline" | "yellow" | "red" | "starts" | "played" | "saves"
  | "assists" | "shots" | "shots_on_target" | "fouls" | "fouls_won" | "offsides"
  | "corners" | "possession" | "tackles" | "passes" | "minutes" | "first_scorer" | "goal_before_minute" | "half_time";

/** Stats each source carries (docs/spikes/S2.md). FPL assists use fantasy rules, so they don't count. */
const CARRIES: Record<SourceId, Set<Stat>> = {
  espn: new Set<Stat>(["goals", "own_goals", "scoreline", "yellow", "red", "starts", "played", "saves", "assists", "shots", "shots_on_target", "fouls", "fouls_won", "offsides", "corners", "possession", "tackles", "passes", "first_scorer", "goal_before_minute", "half_time"]),
  fpl: new Set<Stat>(["goals", "own_goals", "scoreline", "yellow", "red", "starts", "played", "saves", "minutes"]),
};

export function leagueFor(id: string): League | undefined {
  return LEAGUES.find((l) => l.id === id);
}

/** "dual" when two sources carry the stat in that league, "single" for one, undefined if none. */
export function sourceModeFor(leagueId: string, stat: Stat): "dual" | "single" | undefined {
  const league = leagueFor(leagueId);
  if (!league) return undefined;
  const n = league.sources.filter((s) => CARRIES[s].has(stat)).length;
  return n >= 2 ? "dual" : n === 1 ? "single" : undefined;
}

/** Which sources settle a stat in a league. */
export function sourcesFor(leagueId: string, stat: Stat): SourceId[] {
  return leagueFor(leagueId)?.sources.filter((s) => CARRIES[s].has(stat)) ?? [];
}
