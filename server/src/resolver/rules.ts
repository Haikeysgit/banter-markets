// Settlement rules: one football claim plus one source's data gives YES, NO, VOID or UNKNOWN.
// The resolver (Task 12) runs this per source and only settles when the sources agree.
//
// Rules (spec, "Settlement rules"):
// - Only 90 minutes plus stoppage count. Extra time and shootouts never do.
// - Penalties count as goals. Own goals never count for the player who scored them.
// - Postponed or abandoned matches void every market.
// - A player who didn't get on the pitch voids markets on their stats; "starts" is simply NO.
// - Anything the data can't answer for sure is UNKNOWN, never a guess: unfinished matches, a stat
//   the source doesn't carry, a player name that doesn't match exactly one player, events that
//   don't add up to the final score.
import type { SourceId, Stat } from "../football/leagues.js";
import { matchPlayer, normalize } from "../football/names.js";
import type { Fixture, MatchEvent, MatchStats, PlayerStat, TeamStat } from "../football/types.js";
import type { SeasonSpec } from "../season/model.js";

export type Outcome = "yes" | "no" | "void" | "unknown";
export type Op = "gte" | "eq" | "lte";
/** A player as the market names them; aliases are other sources' spellings of the same player. */
export type PlayerRef = { name: string; teamKey: string; aliases?: string[] };

export type TeamStatName =
  | "goals" | "corners" | "shots" | "shots_on_target" | "fouls" | "offsides" | "yellow" | "red"
  | "saves" | "possession" | "tackles" | "passes";

export type PlayerStatName =
  | "goals" | "assists" | "booked" | "yellow" | "red" | "own_goals" | "shots" | "shots_on_target"
  | "fouls" | "fouls_won" | "offsides" | "saves" | "minutes";

export type MarketSpec =
  | { kind: "team_win"; teamKey: string }
  /** Win by at least n goals. */
  | { kind: "win_by"; teamKey: string; n: number }
  | { kind: "draw" }
  | { kind: "scoreline"; home: number; away: number }
  | { kind: "total_goals"; op: Op; n: number }
  | { kind: "both_teams_score" }
  | { kind: "clean_sheet"; teamKey: string }
  /** teamKey "both" adds the two teams together. */
  | { kind: "team_stat"; teamKey: string; stat: TeamStatName; op: Op; n: number }
  /** result is a team key or "draw": the score at half time. */
  | { kind: "half_time"; result: string }
  | { kind: "player_stat"; player: PlayerRef; stat: PlayerStatName; op: Op; n: number }
  | { kind: "player_starts"; player: PlayerRef }
  /** Starts or comes on as a substitute. */
  | { kind: "player_plays"; player: PlayerRef }
  /** First goal of the match by this player; own goals are skipped. */
  | { kind: "first_scorer"; player: PlayerRef }
  /** A goal by either team before this minute of the match clock (stoppage counts at 45 or 90). */
  | { kind: "goal_before"; minute: number };

/** A market on one match: which match, and the claim about it. */
export type MatchSubject = {
  fixture: { key: string; league: string; providerIds: Partial<Record<SourceId, string>>; kickoffUtc: string };
  spec: MarketSpec;
};

/** A season-long market (season/model.ts): which competition and season, and the claim. */
export type SeasonSubject = { season: { league: string; year: number; label: string }; spec: SeasonSpec };

/** What a market row stores in `subject`. */
export type MarketSubject = MatchSubject | SeasonSubject;

export const isSeasonSubject = (s: MarketSubject): s is SeasonSubject => "season" in s;

/** The stat a claim settles on, which decides its sources (leagues.ts `sourcesFor`). */
export function statFor(spec: MarketSpec): Stat {
  switch (spec.kind) {
    case "team_win":
    case "win_by":
    case "draw":
    case "scoreline":
    case "total_goals":
    case "both_teams_score":
    case "clean_sheet":
      return "scoreline";
    case "half_time":
      return "half_time";
    case "first_scorer":
      return "first_scorer";
    case "goal_before":
      return "goal_before_minute";
    case "player_starts":
      return "starts";
    case "player_plays":
      return "played";
    case "team_stat":
      return spec.stat === "goals" ? "scoreline" : spec.stat;
    case "player_stat":
      return PLAYER_STAT[spec.stat];
  }
}

const PLAYER_STAT: Record<PlayerStatName, Stat> = {
  goals: "goals", assists: "assists", booked: "yellow", yellow: "yellow", red: "red", own_goals: "own_goals",
  shots: "shots", shots_on_target: "shots_on_target", fouls: "fouls", fouls_won: "fouls_won", offsides: "offsides",
  saves: "saves", minutes: "minutes",
};

const TEAM_FIELD: Record<TeamStatName, keyof TeamStat> = {
  goals: "goals", corners: "corners", shots: "shots", shots_on_target: "shotsOnTarget", fouls: "fouls", offsides: "offsides",
  yellow: "yellow", red: "red", saves: "saves", possession: "possessionPct", tackles: "tackles", passes: "passes",
};

const PLAYER_FIELD: Record<Exclude<PlayerStatName, "booked">, keyof PlayerStat> = {
  goals: "goals", assists: "assists", yellow: "yellow", red: "red", own_goals: "ownGoals", shots: "shots",
  shots_on_target: "shotsOnTarget", fouls: "foulsCommitted", fouls_won: "foulsWon", offsides: "offsides",
  saves: "saves", minutes: "minutes",
};

/** Stats an extra-time match can still settle, by counting regulation-time events. */
const SPLITTABLE: Partial<Record<PlayerStatName, MatchEvent["type"][]>> = {
  goals: ["goal", "penalty_goal"],
  yellow: ["yellow"],
  red: ["red"],
  booked: ["yellow", "red"],
};

const yesNo = (b: boolean): Outcome => (b ? "yes" : "no");

function compare(v: number | null | undefined, op: Op, n: number): Outcome {
  if (v === null || v === undefined || Number.isNaN(v)) return "unknown";
  return yesNo(op === "gte" ? v >= n : op === "lte" ? v <= n : v === n);
}

const isGoal = (e: MatchEvent) => e.type === "goal" || e.type === "penalty_goal" || e.type === "own_goal";
const half = (e: MatchEvent) => e.period ?? (e.minute <= 45 ? 1 : 2);
/** Events name players the way their own source's roster does. */
const samePlayer = (name: string | undefined, p: PlayerStat) => !!name && normalize(name) === normalize(p.name);

/**
 * Regulation-time goals in match order, or undefined when the events can't be trusted: no events,
 * an extra-time match whose events don't say which period they're in, or a count that doesn't
 * match the 90-minute score.
 */
function regulationGoals(f: Fixture, data: MatchStats, score: { home: number; away: number }): MatchEvent[] | undefined {
  if (!data.events) return undefined;
  const goals = data.events.filter(isGoal);
  if (f.wentToExtraTime && goals.some((e) => e.period === undefined)) return undefined;
  const reg = goals.filter((e) => e.period === undefined || e.period <= 2);
  if (reg.length !== score.home + score.away) return undefined;
  return reg.map((e, i) => ({ e, i })).sort((a, b) => half(a.e) - half(b.e) || a.e.minute - b.e.minute || a.i - b.i).map((x) => x.e);
}

/** The one player on that team the name means (any source's spelling), or undefined. */
function findPlayer(data: MatchStats, ref: PlayerRef): PlayerStat | undefined {
  const team = data.players.filter((p) => p.teamKey === ref.teamKey);
  const i = matchPlayer(team, ref);
  return i === undefined ? undefined : team[i];
}

function playerStat(spec: Extract<MarketSpec, { kind: "player_stat" }>, f: Fixture, data: MatchStats, p: PlayerStat): Outcome {
  if (f.wentToExtraTime) {
    const types = SPLITTABLE[spec.stat];
    if (!types || !data.events || data.events.some((e) => e.period === undefined)) return "unknown";
    const mine = data.events.filter((e) => e.period! <= 2 && types.includes(e.type) && e.teamKey === p.teamKey && samePlayer(e.playerName, p));
    return compare(spec.stat === "booked" ? Math.min(mine.length, 1) : mine.length, spec.op, spec.n);
  }
  if (spec.stat === "booked") return compare(p.yellow + p.red > 0 ? 1 : 0, spec.op, spec.n);
  return compare(p[PLAYER_FIELD[spec.stat]] as number | null, spec.op, spec.n);
}

function teamStat(spec: Extract<MarketSpec, { kind: "team_stat" }>, f: Fixture, data: MatchStats): Outcome {
  // Team totals include extra time and can't be split by period.
  if (f.wentToExtraTime) return "unknown";
  const keys = spec.teamKey === "both" ? [f.home.key, f.away.key] : [spec.teamKey];
  let total = 0;
  for (const k of keys) {
    const v = data.teams.find((t) => t.teamKey === k)?.[TEAM_FIELD[spec.stat]] as number | null | undefined;
    if (v === null || v === undefined) return "unknown";
    total += v;
  }
  return compare(total, spec.op, spec.n);
}

/**
 * The player isn't in this source's line-up for a "starts" or "plays" market. That usually means
 * they weren't in the squad, but it could be a spelling we don't know, so it never settles alone:
 * the resolver accepts it only next to another source that says NO.
 */
export function isAbsent(spec: MarketSpec, data: MatchStats | null): boolean {
  if (spec.kind !== "player_starts" && spec.kind !== "player_plays") return false;
  const squad = data?.players.filter((p) => p.teamKey === spec.player.teamKey) ?? [];
  return squad.length >= 11 && !findPlayer(data!, spec.player);
}

export function settle(spec: MarketSpec, f: Fixture, data: MatchStats | null): Outcome {
  if (f.status === "postponed" || f.status === "abandoned") return "void";
  if (f.status !== "finished" || !data || !f.score90) return "unknown";
  const { home: h, away: a } = f.score90;
  const goalsFor = (k: string) => (k === f.home.key ? h : k === f.away.key ? a : undefined);
  const goalsAgainst = (k: string) => (k === f.home.key ? a : k === f.away.key ? h : undefined);

  switch (spec.kind) {
    case "team_win": {
      const gf = goalsFor(spec.teamKey);
      return gf === undefined ? "unknown" : yesNo(gf > goalsAgainst(spec.teamKey)!);
    }
    case "win_by": {
      const gf = goalsFor(spec.teamKey);
      return gf === undefined ? "unknown" : yesNo(gf - goalsAgainst(spec.teamKey)! >= spec.n);
    }
    case "draw":
      return yesNo(h === a);
    case "scoreline":
      return yesNo(h === spec.home && a === spec.away);
    case "total_goals":
      return compare(h + a, spec.op, spec.n);
    case "both_teams_score":
      return yesNo(h > 0 && a > 0);
    case "clean_sheet": {
      const ga = goalsAgainst(spec.teamKey);
      return ga === undefined ? "unknown" : yesNo(ga === 0);
    }
    case "team_stat":
      // Goals come from the 90-minute score, which holds even when extra time was played.
      if (spec.stat === "goals") return compare(spec.teamKey === "both" ? h + a : goalsFor(spec.teamKey), spec.op, spec.n);
      return teamStat(spec, f, data);
    case "half_time": {
      if (spec.result !== "draw" && goalsFor(spec.result) === undefined) return "unknown";
      let ht = { home: 0, away: 0 };
      if (h + a > 0) {
        const reg = regulationGoals(f, data, f.score90);
        if (!reg || reg.some((e) => e.period === undefined)) return "unknown";
        const first = reg.filter((e) => e.period === 1);
        ht = { home: first.filter((e) => e.teamKey === f.home.key).length, away: first.filter((e) => e.teamKey === f.away.key).length };
      }
      if (spec.result === "draw") return yesNo(ht.home === ht.away);
      return yesNo(spec.result === f.home.key ? ht.home > ht.away : ht.away > ht.home);
    }
    case "goal_before": {
      if (h + a === 0) return "no";
      const reg = regulationGoals(f, data, f.score90);
      return reg ? yesNo(reg.some((e) => e.minute < spec.minute)) : "unknown";
    }
    case "player_starts": {
      const p = findPlayer(data, spec.player);
      return !p || p.started === null ? "unknown" : yesNo(p.started);
    }
    case "player_plays": {
      const p = findPlayer(data, spec.player);
      return p ? yesNo(p.played) : "unknown";
    }
    case "player_stat": {
      const p = findPlayer(data, spec.player);
      if (!p) return "unknown";
      if (!p.played) return "void";
      return playerStat(spec, f, data, p);
    }
    case "first_scorer": {
      const p = findPlayer(data, spec.player);
      if (!p) return "unknown";
      if (!p.played) return "void";
      if (h + a === 0) return "no";
      const reg = regulationGoals(f, data, f.score90);
      if (!reg) return "unknown";
      const first = reg.find((e) => e.type !== "own_goal");
      return yesNo(!!first && first.teamKey === p.teamKey && samePlayer(first.playerName, p));
    }
  }
}
