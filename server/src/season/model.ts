// Season-long markets: deciding them from the table, and pricing them by simulating the rest of
// the season.
//
// Deciding (what the resolver settles on):
// - Before the end, only when the table makes the answer certain on points alone: a team that
//   could still be caught or tied stays open, because tiebreakers differ by league.
// - At the end (no fixtures left and every team has played them all), by the league's official
//   rank, which already applies its own tiebreakers.
//
// Pricing (the opening price): each team's goals for and against so far, pulled toward the
// league average while the sample is small, give expected goals for every remaining fixture; we
// play the rest of the season many times and count how often the claim comes true.

export type SeasonOutcome = "champion" | "top4" | "relegated" | "above";
export type SeasonSpec = { kind: "season"; league: string; outcome: SeasonOutcome; teamKey: string; otherKey?: string };
export type TableRow = { teamKey: string; name: string; played: number; points: number; gf: number; ga: number; rank: number };
export type Fixturette = { home: string; away: string };
export type LeagueOpts = { top?: number; relegation: number; gamesPerTeam?: number };

/** Automatic relegation places by league (play-off places don't count as relegated). */
export const RELEGATION_PLACES: Record<string, number> = { "eng.1": 3, "esp.1": 3, "ita.1": 3, "ger.1": 2, "fra.1": 2 };
export const TOP_PLACES = 4;

type Verdict = "yes" | "no" | "unknown";

export function decideLeague(spec: SeasonSpec, table: TableRow[], remaining: Fixturette[], opts: LeagueOpts): Verdict {
  const n = table.length;
  const top = opts.top ?? TOP_PLACES;
  const me = table.find((r) => r.teamKey === spec.teamKey);
  const other = spec.otherKey ? table.find((r) => r.teamKey === spec.otherKey) : undefined;
  if (!me || (spec.outcome === "above" && !other)) return "unknown";

  const perTeam = opts.gamesPerTeam ?? 2 * (n - 1);
  if (remaining.length === 0) {
    // The final table, but only once it shows every game played: a lagging table never settles.
    if (table.some((r) => r.played !== perTeam)) return "unknown";
    const yes =
      spec.outcome === "champion" ? me.rank === 1 :
      spec.outcome === "top4" ? me.rank <= top :
      spec.outcome === "relegated" ? me.rank > n - opts.relegation :
      me.rank < other!.rank;
    return yes ? "yes" : "no";
  }

  const left = (k: string) => remaining.filter((f) => f.home === k || f.away === k).length;
  const max = (r: TableRow) => r.points + 3 * left(r.teamKey);
  const others = table.filter((r) => r.teamKey !== me.teamKey);
  const canReach = others.filter((o) => max(o) >= me.points).length; // could finish level or above
  const surelyAbove = others.filter((o) => o.points > max(me)).length;
  const surelyBelow = others.filter((o) => max(o) < me.points).length;
  switch (spec.outcome) {
    case "champion":
      return canReach === 0 ? "yes" : surelyAbove > 0 ? "no" : "unknown";
    case "top4":
      return canReach < top ? "yes" : surelyAbove >= top ? "no" : "unknown";
    case "relegated":
      return surelyAbove >= n - opts.relegation ? "yes" : surelyBelow >= opts.relegation ? "no" : "unknown";
    case "above":
      return me.points > max(other!) ? "yes" : other!.points > max(me) ? "no" : "unknown";
  }
}

// ---------- simulation ----------

/** Seeded random numbers so the same table and seed always give the same price. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function poisson(lambda: number, r: () => number): number {
  const l = Math.exp(-lambda);
  let k = 0;
  let p = 1;
  do {
    k++;
    p *= r();
  } while (p > l);
  return k - 1;
}

/**
 * Matches of prior pulling a team toward the league average. Half a season of goals overstates
 * how far apart teams really are, so a long prior keeps title races honestly open.
 */
const PRIOR_GAMES = 20;
/** Home sides score about 12% more than average and away sides 12% less. */
const HOME = 1.12;
const LEAGUE_AVG_FALLBACK = 1.35;

export function simulateLeague(spec: SeasonSpec, table: TableRow[], remaining: Fixturette[], opts: LeagueOpts & { runs?: number; seed?: number }): number {
  const n = table.length;
  const idx = new Map(table.map((r, i) => [r.teamKey, i]));
  const me = idx.get(spec.teamKey);
  const other = spec.otherKey !== undefined ? idx.get(spec.otherKey) : undefined;
  if (me === undefined || (spec.outcome === "above" && other === undefined)) return 0;

  const played = table.reduce((s, r) => s + r.played, 0);
  const mu = played > 0 ? table.reduce((s, r) => s + r.gf, 0) / played : LEAGUE_AVG_FALLBACK;
  const att = table.map((r) => (r.gf + PRIOR_GAMES * mu) / (r.played + PRIOR_GAMES) / mu);
  const def = table.map((r) => (r.ga + PRIOR_GAMES * mu) / (r.played + PRIOR_GAMES) / mu);
  const games = remaining
    .map((f) => ({ h: idx.get(f.home), a: idx.get(f.away) }))
    .filter((g): g is { h: number; a: number } => g.h !== undefined && g.a !== undefined)
    .map((g) => ({ ...g, lh: mu * HOME * att[g.h] * def[g.a], la: (mu / HOME) * att[g.a] * def[g.h] }));

  // Within a point of the true chance, and quick enough not to hold up everyone else's requests.
  const runs = opts.runs ?? 4_000;
  const top = opts.top ?? TOP_PLACES;
  const r = rng(opts.seed ?? 20261221);
  const pts = new Array<number>(n);
  const gd = new Array<number>(n);
  const gf = new Array<number>(n);
  const tie = new Array<number>(n);
  const order = table.map((_, i) => i);
  let yes = 0;
  for (let run = 0; run < runs; run++) {
    for (let i = 0; i < n; i++) {
      pts[i] = table[i].points;
      gd[i] = table[i].gf - table[i].ga;
      gf[i] = table[i].gf;
      tie[i] = r();
    }
    for (const g of games) {
      const h = poisson(g.lh, r);
      const a = poisson(g.la, r);
      gd[g.h] += h - a;
      gd[g.a] += a - h;
      gf[g.h] += h;
      gf[g.a] += a;
      if (h > a) pts[g.h] += 3;
      else if (a > h) pts[g.a] += 3;
      else {
        pts[g.h] += 1;
        pts[g.a] += 1;
      }
    }
    order.sort((x, y) => pts[y] - pts[x] || gd[y] - gd[x] || gf[y] - gf[x] || tie[y] - tie[x]);
    const pos = order.indexOf(me) + 1;
    const hit =
      spec.outcome === "champion" ? pos === 1 :
      spec.outcome === "top4" ? pos <= top :
      spec.outcome === "relegated" ? pos > n - opts.relegation :
      pos < order.indexOf(other!) + 1;
    if (hit) yes++;
  }
  return yes / runs;
}

// ---------- Champions League winner ----------

export type CupStatus = "alive" | "out" | "won";
export type CupTeam = { teamKey: string; gfPerGame: number; gaPerGame: number; alive: boolean };

export const decideCup = (s: CupStatus): Verdict => (s === "won" ? "yes" : s === "out" ? "no" : "unknown");

function winOrHalfDraw(lh: number, la: number): number {
  const ph = [Math.exp(-lh)];
  const pa = [Math.exp(-la)];
  for (let k = 1; k <= 10; k++) {
    ph.push((ph[k - 1] * lh) / k);
    pa.push((pa[k - 1] * la) / k);
  }
  let win = 0;
  let draw = 0;
  for (let i = 0; i <= 10; i++) for (let j = 0; j <= 10; j++) (i > j ? (win += ph[i] * pa[j]) : i === j ? (draw += ph[i] * pa[j]) : 0);
  // A level tie goes to extra time and penalties: call that a coin flip.
  return win + draw / 2;
}

/**
 * Chance to win the competition from here: beating an average side still in it, once per round
 * left, relative to every other side still in it. A rough model: the crowd sharpens it.
 */
export function cupChance(teamKey: string, teams: CupTeam[], roundsLeft: number): number {
  const alive = teams.filter((t) => t.alive);
  if (!alive.some((t) => t.teamKey === teamKey)) return 0;
  // Against an average side, a team scores its usual rate and concedes its usual rate.
  const strength = (t: CupTeam) => winOrHalfDraw(t.gfPerGame, t.gaPerGame) ** Math.max(1, roundsLeft);
  const total = alive.reduce((s, t) => s + strength(t), 0);
  return strength(alive.find((t) => t.teamKey === teamKey)!) / total;
}
