// A player's chance on a stat (goals, assists, shots, cards...): their count per team match so
// far, as a Poisson count. Per team match already carries how often they start, get subbed or
// sit out; availability scales it down for injury doubts.
import type { Op } from "../resolver/rules.js";

export type PlayerRates = {
  /** The stat so far: goals, assists, shots... */
  count: number;
  /** Expected count where the data has it (xG, xA): blended in to steady a lucky or unlucky run. */
  expected?: number;
  /** Minutes played over the same matches, where the source reports them (not used in the rate). */
  minutes?: number;
  /** Matches their team played over the same stretch. */
  teamGames: number;
  /** Chance they play at all (injury news), 1 when fit. */
  availability?: number;
};

function poissonCdf(lambda: number, n: number): number {
  let p = Math.exp(-lambda);
  let s = 0;
  for (let k = 0; k <= n; k++) {
    s += p;
    p = (p * lambda) / (k + 1);
  }
  return s;
}

/** Probability of the claim, or undefined when there's no record to rate them on. */
export function playerProb(claim: { stat: string; op: Op; n: number }, r: PlayerRates): number | undefined {
  if (r.teamGames <= 0) return undefined;
  const count = r.expected === undefined ? r.count : (r.count + r.expected) / 2;
  const lambda = (count / r.teamGames) * Math.max(0, Math.min(1, r.availability ?? 1));
  const { op, n } = claim;
  if (op === "gte") return n <= 0 ? 1 : 1 - poissonCdf(lambda, n - 1);
  if (op === "lte") return poissonCdf(lambda, n);
  return poissonCdf(lambda, n) - (n > 0 ? poissonCdf(lambda, n - 1) : 0);
}
