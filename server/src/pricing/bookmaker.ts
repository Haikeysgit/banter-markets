// Bookmaker match lines (ESPN carries them for upcoming matches). A bookmaker's three prices add
// up to more than 100%: the extra is their margin. We take it out and keep the rest as the best
// guess at each outcome. We use the numbers to open a market, never the bookmaker's name.

/** Three-way result plus, when listed, the over/under goals line. Probabilities sum to 1. */
export type MatchLine = { home: number; draw: number; away: number; total?: { goals: number; over: number } };

/** American odds as a probability: +125 is 100/225, -115 is 115/215. */
export function americanToProb(ml: number): number | undefined {
  if (!Number.isFinite(ml) || ml === 0) return undefined;
  return ml > 0 ? 100 / (ml + 100) : -ml / (-ml + 100);
}

/** Scale probabilities that include a margin back to a total of 1. */
export function devig(ps: number[]): number[] {
  const sum = ps.reduce((a, b) => a + b, 0);
  return ps.map((p) => p / sum);
}

const ml = (v: unknown) =>
  typeof v === "number" ? americanToProb(v) : typeof v === "string" && v.trim() !== "" ? americanToProb(Number(v)) : undefined;

/** ESPN's `pickcenter` entry as a line, or undefined when any of the three results lacks a price. */
export function lineFromPickcenter(p: any): MatchLine | undefined {
  if (!p) return undefined;
  const h = ml(p.homeTeamOdds?.moneyLine);
  const d = ml(p.drawOdds?.moneyLine);
  const a = ml(p.awayTeamOdds?.moneyLine);
  if (h === undefined || d === undefined || a === undefined) return undefined;
  const [home, draw, away] = devig([h, d, a]);
  const line: MatchLine = { home, draw, away };
  const over = ml(p.overOdds);
  const under = ml(p.underOdds);
  const goals = Number(p.overUnder);
  if (over !== undefined && under !== undefined && Number.isFinite(goals) && goals > 0) {
    line.total = { goals, over: devig([over, under])[0] };
  }
  return line;
}
