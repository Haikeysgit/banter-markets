// The goals model bookmakers start from: each team's goals in a match follow a Poisson
// distribution. Fitted to a match's bookmaker line, it prices every score-based claim on that
// match (both teams to score, clean sheets, exact scores, any goals total) consistently.
import type { Fixture } from "../football/types.js";
import type { MarketSpec } from "../resolver/rules.js";
import type { MatchLine } from "./bookmaker.js";

/** Expected goals for each side of the match. */
export type Goals = { home: number; away: number };

const MAX_GOALS = 10;
/** Share of a match's goals that come before half time (about 45% across top leagues). */
const FIRST_HALF_SHARE = 0.45;

function pmf(lambda: number): number[] {
  const out: number[] = [Math.exp(-lambda)];
  for (let k = 1; k <= MAX_GOALS; k++) out.push((out[k - 1] * lambda) / k);
  return out;
}

/** Total probability of the scores (home i, away j) that `keep` accepts. */
function sum(g: Goals, keep: (i: number, j: number) => boolean): number {
  const h = pmf(g.home);
  const a = pmf(g.away);
  let s = 0;
  for (let i = 0; i <= MAX_GOALS; i++) for (let j = 0; j <= MAX_GOALS; j++) if (keep(i, j)) s += h[i] * a[j];
  return s;
}

const cmp = (v: number, op: "gte" | "eq" | "lte", n: number) => (op === "gte" ? v >= n : op === "lte" ? v <= n : v === n);

/** Probability of a score-based claim under `g`, or undefined for claims goals alone can't price. */
export function scoreProb(g: Goals, spec: MarketSpec, f: Fixture): number | undefined {
  const isHome = (k: string) => (k === f.home.key ? true : k === f.away.key ? false : undefined);
  switch (spec.kind) {
    case "team_win": {
      const h = isHome(spec.teamKey);
      return h === undefined ? undefined : sum(g, (i, j) => (h ? i > j : j > i));
    }
    case "win_by": {
      const h = isHome(spec.teamKey);
      return h === undefined ? undefined : sum(g, (i, j) => (h ? i - j : j - i) >= spec.n);
    }
    case "team_stat": {
      if (spec.stat !== "goals") return undefined;
      if (spec.teamKey === "both") return sum(g, (i, j) => cmp(i + j, spec.op, spec.n));
      const h = isHome(spec.teamKey);
      return h === undefined ? undefined : sum(g, (i, j) => cmp(h ? i : j, spec.op, spec.n));
    }
    case "draw":
      return sum(g, (i, j) => i === j);
    case "scoreline":
      return sum(g, (i, j) => i === spec.home && j === spec.away);
    case "total_goals":
      return sum(g, (i, j) => cmp(i + j, spec.op, spec.n));
    case "both_teams_score":
      return sum(g, (i, j) => i > 0 && j > 0);
    case "clean_sheet": {
      const h = isHome(spec.teamKey);
      return h === undefined ? undefined : sum(g, (i, j) => (h ? j === 0 : i === 0));
    }
    case "half_time": {
      const ht = { home: g.home * FIRST_HALF_SHARE, away: g.away * FIRST_HALF_SHARE };
      if (spec.result === "draw") return sum(ht, (i, j) => i === j);
      const h = isHome(spec.result);
      return h === undefined ? undefined : sum(ht, (i, j) => (h ? i > j : j > i));
    }
    case "goal_before":
      return 1 - Math.exp(-(g.home + g.away) * (Math.min(spec.minute, 90) / 90));
    default:
      return undefined;
  }
}

function loss(g: Goals, line: MatchLine): number {
  let l = (sum(g, (i, j) => i > j) - line.home) ** 2 + (sum(g, (i, j) => i === j) - line.draw) ** 2;
  if (line.total) l += (sum(g, (i, j) => i + j > line.total!.goals) - line.total.over) ** 2;
  return l;
}

/** Expected goals that best reproduce a bookmaker line: a coarse grid, then a fine one. */
export function fitGoals(line: MatchLine): Goals {
  let best: Goals = { home: 1.4, away: 1.1 };
  let bestLoss = Infinity;
  const search = (from: Goals, span: number, step: number) => {
    for (let h = Math.max(0.05, from.home - span); h <= from.home + span + 1e-9; h += step) {
      for (let a = Math.max(0.05, from.away - span); a <= from.away + span + 1e-9; a += step) {
        const l = loss({ home: h, away: a }, line);
        if (l < bestLoss) [bestLoss, best] = [l, { home: h, away: a }];
      }
    }
  };
  search({ home: 2.25, away: 2.25 }, 2.2, 0.1);
  search(best, 0.1, 0.01);
  return best;
}
