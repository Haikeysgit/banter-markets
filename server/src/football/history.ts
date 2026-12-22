// Opening odds from form (spec, "Market maker"): how the same claim went in recent matches.
// A team market reads both teams' recent matches, each from its own side: "Barcelona win" counts
// Barcelona's wins and Osasuna's defeats. A player market reads the player's team only. The same
// settlement rules that pay markets (resolver/rules.ts) decide each past match, so a claim is
// judged one way, whether it settles a bet or prices one.
import type { PlayerRates } from "../pricing/player.js";
import { isAbsent, settle, type MarketSpec, type Outcome, type PlayerStatName } from "../resolver/rules.js";
import { matchPlayer } from "./names.js";
import type { Fixture, MatchStats, PlayerStat } from "./types.js";

/** Recent matches per team, newest first. More than this stops telling you about current form. */
export const HISTORY_GAMES = 8;
/** Opening odds are a starting point: a draft never waits long for them. */
export const HISTORY_TIMEOUT_MS = 12_000;
const CACHE_MS = 60 * 60_000;

export type RecentSource = {
  /** A team's finished matches before `before`, newest first; `providerId` is the upcoming match. */
  recentResults(providerId: string, teamKey: string, before: Date, limit: number): Promise<Fixture[]>;
  getMatchStats(providerId: string): Promise<MatchStats | null>;
};

/** Claims a final score decides on its own; everything else needs the match's stats. */
const SCORE_ONLY = new Set<MarketSpec["kind"]>(["team_win", "win_by", "draw", "scoreline", "total_goals", "both_teams_score", "clean_sheet"]);
const NO_STATS: MatchStats = { players: [], teams: [], events: [] };

const otherSide = (g: Fixture, k: string) => (g.home.key === k ? g.away.key : g.home.key);

/**
 * The claim as it reads in a past match of `team`. A team the claim names becomes `team` itself if
 * it is `team`, or `team`'s opponent that day if it is the other side of the upcoming match.
 */
function asSeenBy(spec: MarketSpec, team: string, upcoming: Fixture, g: Fixture): MarketSpec {
  const swap = (k: string) => (k === team ? k : k === otherSide(upcoming, team) ? otherSide(g, team) : k);
  switch (spec.kind) {
    case "team_win":
    case "win_by":
    case "clean_sheet":
      return { ...spec, teamKey: swap(spec.teamKey) };
    case "team_stat":
      return spec.teamKey === "both" ? spec : { ...spec, teamKey: swap(spec.teamKey) };
    case "half_time":
      return spec.result === "draw" ? spec : { ...spec, result: swap(spec.result) };
    default:
      return spec;
  }
}

/** A scoreline names positions in the upcoming match: read it as goals for and against `team`. */
function scorelineOutcome(spec: Extract<MarketSpec, { kind: "scoreline" }>, team: string, upcoming: Fixture, g: Fixture): Outcome {
  if (g.status !== "finished" || !g.score90) return "unknown";
  const atHome = upcoming.home.key === team;
  const [wantFor, wantAgainst] = atHome ? [spec.home, spec.away] : [spec.away, spec.home];
  const gf = g.home.key === team ? g.score90.home : g.score90.away;
  const ga = g.home.key === team ? g.score90.away : g.score90.home;
  return gf === wantFor && ga === wantAgainst ? "yes" : "no";
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`opening odds timed out after ${ms}ms`)), ms);
    p.then((v) => (clearTimeout(t), resolve(v)), (e) => (clearTimeout(t), reject(e)));
  });
}

/** How the claim went in recent matches, YES and NO only: voids and unknowns say nothing. */
export function recentOutcomes(src: RecentSource, opts: { timeoutMs?: number; games?: number } = {}) {
  const games = opts.games ?? HISTORY_GAMES;
  const cache = new Map<string, { at: number; out: ("yes" | "no")[] }>();

  async function run(spec: MarketSpec, f: Fixture): Promise<("yes" | "no")[]> {
    const teams =
      spec.kind === "player_stat" || spec.kind === "player_starts" || spec.kind === "player_plays" || spec.kind === "first_scorer"
        ? [spec.player.teamKey]
        : [f.home.key, f.away.key];
    const seen = new Set<string>();
    const out: ("yes" | "no")[] = [];
    for (const team of teams) {
      const recent = await src.recentResults(f.providerIds.espn, team, f.kickoffUtc, games);
      for (const g of recent.filter((g) => g.kickoffUtc < f.kickoffUtc).slice(0, games)) {
        // A match between the two teams shows up in both lists; it is one match.
        if (seen.has(g.key)) continue;
        seen.add(g.key);
        let o: Outcome;
        if (spec.kind === "scoreline") o = scorelineOutcome(spec, team, f, g);
        else {
          const data = SCORE_ONLY.has(spec.kind) ? NO_STATS : await src.getMatchStats(g.providerIds.espn);
          o = settle(asSeenBy(spec, team, f, g), g, data);
          // Left out of the squad that day: for a price, that's a match they didn't start or play.
          if (o === "unknown" && isAbsent(spec, data)) o = "no";
        }
        if (o === "yes" || o === "no") out.push(o);
      }
    }
    return out;
  }

  return async (spec: MarketSpec, f: Fixture): Promise<("yes" | "no")[]> => {
    const key = `${f.key}|${JSON.stringify(spec)}`;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.out;
    const out = await withTimeout(run(spec, f), opts.timeoutMs ?? HISTORY_TIMEOUT_MS);
    cache.set(key, { at: Date.now(), out });
    return out;
  };
}

/** Matches a player's rate is read over: enough to steady it, recent enough to reflect form. */
export const RATE_GAMES = 10;

const STAT_VALUE: Partial<Record<PlayerStatName, (p: PlayerStat) => number | null>> = {
  goals: (p) => p.goals,
  assists: (p) => p.assists,
  shots: (p) => p.shots,
  shots_on_target: (p) => p.shotsOnTarget,
  fouls: (p) => p.foulsCommitted,
  fouls_won: (p) => p.foulsWon,
  offsides: (p) => p.offsides,
  saves: (p) => p.saves,
  yellow: (p) => p.yellow,
  booked: (p) => p.yellow + p.red,
};

/**
 * A player's count of a stat over their team's recent matches, for the rate model. Matches they
 * missed count as team matches with nothing from them, which is what rotation and injury cost.
 */
export function recentPlayerRates(src: RecentSource, opts: { timeoutMs?: number; games?: number } = {}) {
  const games = opts.games ?? RATE_GAMES;
  return (spec: Extract<MarketSpec, { kind: "player_stat" }>, f: Fixture): Promise<PlayerRates | undefined> => {
    const value = STAT_VALUE[spec.stat];
    if (!value) return Promise.resolve(undefined);
    const run = async (): Promise<PlayerRates | undefined> => {
      const recent = await src.recentResults(f.providerIds.espn, spec.player.teamKey, f.kickoffUtc, games);
      let count = 0;
      let minutes = 0;
      let teamGames = 0;
      let seen = false;
      for (const g of recent.filter((g) => g.kickoffUtc < f.kickoffUtc).slice(0, games)) {
        const data = await src.getMatchStats(g.providerIds.espn);
        if (!data) continue;
        teamGames++;
        const squad = data.players.filter((p) => p.teamKey === spec.player.teamKey);
        const i = matchPlayer(squad, spec.player);
        // Not on the pitch that day: a team match with nothing from them.
        if (i === undefined || !squad[i].played) continue;
        const v = value(squad[i]);
        if (v === null) return undefined; // this source doesn't carry the stat
        seen = true;
        count += v;
        minutes += squad[i].minutes ?? 0;
      }
      return seen ? { count, minutes, teamGames } : undefined;
    };
    return withTimeout(run(), opts.timeoutMs ?? HISTORY_TIMEOUT_MS);
  };
}
