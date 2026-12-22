// Opening price for a market, best source first (spec, "Market maker"):
// 1. the bookmaker line for the match: results and the listed goals line straight from it, every
//    other score-based claim from goals fitted to it;
// 2. a scoring-rate model for player stats;
// 3. how the claim went in recent matches of the teams involved;
// 4. even money, when nothing answers. A price is a starting point: it never blocks a market.
import { openingOdds } from "../agent/odds.js";
import type { Fixture } from "../football/types.js";
import type { MarketSpec } from "../resolver/rules.js";
import type { MatchLine } from "./bookmaker.js";
import { playerProb, type PlayerRates } from "./player.js";
import { fitGoals, scoreProb } from "./poisson.js";

export type PriceSources = {
  line: (f: Fixture) => Promise<MatchLine | undefined>;
  form: (spec: MarketSpec, f: Fixture) => Promise<("yes" | "no")[]>;
  player: (spec: Extract<MarketSpec, { kind: "player_stat" }>, f: Fixture) => Promise<PlayerRates | undefined>;
};

const MIN_BPS = 1000;
const MAX_BPS = 9000;
export const toBps = (p: number) => Math.min(MAX_BPS, Math.max(MIN_BPS, Math.round(p * 10_000)));

const SCORE_KINDS = new Set<MarketSpec["kind"]>(["team_win", "win_by", "draw", "scoreline", "total_goals", "both_teams_score", "clean_sheet", "half_time", "goal_before"]);
/** Player stats that come as counts, so a rate model fits them. */
const RATE_STATS = new Set(["goals", "assists", "shots", "shots_on_target", "fouls", "fouls_won", "offsides", "saves", "yellow", "booked"]);

function fromLine(line: MatchLine, spec: MarketSpec, f: Fixture): number | undefined {
  if (spec.kind === "team_win") return spec.teamKey === f.home.key ? line.home : spec.teamKey === f.away.key ? line.away : undefined;
  if (spec.kind === "draw") return line.draw;
  if (spec.kind === "total_goals" && line.total) {
    // "3+ goals" is over 2.5 and "2 or fewer" is under 2.5: the listed line answers directly.
    if (spec.op === "gte" && spec.n - 0.5 === line.total.goals) return line.total.over;
    if (spec.op === "lte" && spec.n + 0.5 === line.total.goals) return 1 - line.total.over;
  }
  return scoreProb(fitGoals(line), spec, f);
}

export function openingPrice(src: PriceSources, opts: { log?: (msg: string) => void } = {}) {
  return async (spec: MarketSpec, f: Fixture): Promise<number> => {
    const why: string[] = [];
    const attempt = async <T>(what: string, fn: () => Promise<T | undefined>): Promise<T | undefined> => {
      try {
        return await fn();
      } catch (e) {
        why.push(`${what}: ${(e as Error)?.message ?? e}`);
        return undefined;
      }
    };
    if (SCORE_KINDS.has(spec.kind) || (spec.kind === "team_stat" && spec.stat === "goals")) {
      const p = await attempt("line", async () => {
        const line = await src.line(f);
        return line && fromLine(line, spec, f);
      });
      if (p !== undefined) return toBps(p);
    }
    if (spec.kind === "player_stat" && RATE_STATS.has(spec.stat)) {
      const p = await attempt("player", async () => {
        const r = await src.player(spec, f);
        return r && playerProb({ stat: spec.stat, op: spec.op, n: spec.n }, r);
      });
      if (p !== undefined) return toBps(p);
    }
    const form = await attempt("form", () => src.form(spec, f));
    const bps = form ? openingOdds(form) : 5000;
    // Even money means no source could price it: say so, never silently.
    if (bps === 5000 && (!form || form.length < 3)) opts.log?.(`opening price fell back to 50% for ${spec.kind} on ${f.key}: ${why.join("; ") || "too few recent matches"}`);
    return bps;
  };
}
