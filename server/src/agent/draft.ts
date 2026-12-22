// Turns a parsed claim into a market draft: finds the real player or team and the match, builds
// the exact rule people bet on, and picks the sources that will settle it. Anything it can't pin
// down becomes one clarifying question or a refusal with the reason, never a guess.
import { EntityIndex, type PlayerCandidate } from "../football/entityIndex.js";
import { LEAGUES, leagueFor, sourcesFor } from "../football/leagues.js";
import { findTeams, matchPlayer, normalize, teamName } from "../football/names.js";
import type { Fixture, FootballProvider } from "../football/types.js";
import type { MarketDraft } from "../markets/service.js";
import { statFor, type MarketSpec, type MatchSubject, type Op, type PlayerRef, type PlayerStatName, type TeamStatName } from "../resolver/rules.js";
import { PLAYER_STATS, TEAM_STATS, type ParsedClaim } from "./claim.js";
import { draftSeason, type SeasonDeps } from "./seasonDraft.js";

const DAY = 86_400_000;
/**
 * The house's money in each market's pool. It sets how far a bet moves the price: with 50,000 test
 * USD the biggest bet ($500) moves a 10% or a 50% market by under 2 points. With the old 1,000,
 * $300 took a 10% market to 60% (owner, 2026-12-22). What's left comes back at settlement.
 */
export const CIRCLE_LIQUIDITY = 500_000_000_000n;
export const MATCHDAY_LIQUIDITY = 500_000_000_000n;

export type DraftDeps = {
  /** Fixtures for every covered league. */
  espn: FootballProvider;
  /** Premier League second source. */
  fpl?: FootballProvider;
  /** Every player the data knows around a date. */
  players: (around: Date) => Promise<PlayerCandidate[]>;
  /** League tables and Champions League status, for season-long markets (agent/seasonDraft.ts). */
  season?: SeasonDeps;
  /** Opening price in basis points (pricing/opening.ts). Without it a market opens at 50%. */
  price?: (spec: MarketSpec, f: Fixture) => Promise<number>;
};

export type DraftCtx = { userTz: string; nowUtc: Date; circleId: string | null; creatorId: string | null; matchday?: boolean };

export type ChoiceOption = { label: string; name: string; teamKey: string };
export type PendingChoice = { field: "player" | "team" | "opponent"; options: ChoiceOption[] };

export type DraftOutcome = { draft: MarketDraft } | { clarify: string; pending: PendingChoice } | { refuse: string };

const COVERED = (() => {
  const names = LEAGUES.map((l) => l.name);
  return `${names.slice(0, -1).join(", ")} and the ${names.at(-1)}`;
})();

// ---------- dates in the user's time zone ----------

const localDate = (d: Date, tz: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
const localWeekday = (d: Date, tz: string) => new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "long" }).format(d).toLowerCase();
const addDays = (ymd: string, n: number) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/** "Mon 21 Dec, 21:00 (Lagos time)". */
export function localKickoff(d: Date, tz: string): string {
  const day = new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "short", day: "numeric", month: "short" }).format(d).replace(",", "");
  const time = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
  const city = tz.split("/").at(-1)!.replace(/_/g, " ");
  return `${day}, ${time} (${city} time)`;
}

/** The local day a "when" names, or undefined for "the next week". */
/** The local days a "when" allows: one day, the two of a weekend, or undefined for "the next match". */
function targetDays(when: string | undefined, now: Date, tz: string): string[] | undefined {
  if (when?.toLowerCase().trim() !== "weekend") {
    const day = targetDay(when, now, tz);
    return day ? [day] : undefined;
  }
  const sunday = targetDay("sunday", now, tz)!;
  return [addDays(sunday, -1), sunday]; // said on a Sunday, that's today
}

function targetDay(when: string | undefined, now: Date, tz: string): string | undefined {
  if (!when) return undefined;
  const w = when.toLowerCase().trim();
  const today = localDate(now, tz);
  if (w === "today" || w === "tonight") return today;
  if (w === "tomorrow") return addDays(today, 1);
  if (/^\d{4}-\d{2}-\d{2}$/.test(w)) return w;
  const i = WEEKDAYS.indexOf(w);
  if (i >= 0) {
    const from = WEEKDAYS.indexOf(localWeekday(now, tz));
    return addDays(today, (i - from + 7) % 7);
  }
  return undefined;
}

// ---------- names ----------

/** Directory entries that are the same player under another spelling, grouped. */
function groupPlayers(cands: PlayerCandidate[]): PlayerCandidate[][] {
  const groups: PlayerCandidate[][] = [];
  for (const c of [...cands].sort((a, b) => a.name.length - b.name.length)) {
    const g = groups.find((g) => g[0].teamKey === c.teamKey && matchPlayer([{ name: g[0].name }], { name: c.name }) === 0);
    if (g) g.push(c);
    else groups.push([c]);
  }
  return groups;
}

type Resolved<T> = { ok: T } | { clarify: string; pending: PendingChoice } | { refuse: string };

/**
 * Whom people mean by a shared name, when it's obvious: "Palmer" is Cole, not Ipswich's keeper. Only
 * for players at different clubs, one well known and at least five times more so than the rest. The
 * card shows the full name and face, so a wrong guess is seen before anyone opens the market.
 */
function theFamousOne(groups: PlayerCandidate[][]): PlayerCandidate[] | undefined {
  const known = groups.map((g) => ({ g, club: g[0].teamKey, fame: g.map((p) => p.popularity).find((x) => x !== undefined) }));
  if (known.length < 2 || known.some((k) => k.fame === undefined)) return undefined;
  const [first, ...rest] = known.sort((a, b) => b.fame! - a.fame!);
  return first.fame! >= 3 && rest.every((r) => r.club !== first.club && first.fame! >= 5 * r.fame!) ? first.g : undefined;
}

async function resolvePlayer(claim: ParsedClaim, ctx: DraftCtx, deps: DraftDeps, extraTeams: { key: string; name: string }[]): Promise<Resolved<PlayerRef>> {
  const dir = await deps.players(ctx.nowUtc);
  const idx = new EntityIndex(dir);
  let cands = idx.resolvePlayer(claim.player!, ctx.nowUtc);
  const hint = claim.team ? findTeams(claim.team, extraTeams) : [];
  if (hint.length === 1) {
    const onTeam = cands.filter((c) => c.teamKey === hint[0].key);
    if (onTeam.length) cands = onTeam;
  }
  const groups = groupPlayers(cands);
  if (!groups.length) return { refuse: `I can't find a player called "${claim.player}" in the ${COVERED}. Check the spelling?` };
  const famous = theFamousOne(groups);
  if (groups.length > 1 && !famous) {
    const options = groups.slice(0, 4).map((g) => ({ label: `${g[0].name} (${teamName(g[0].teamKey)})`, name: g[0].name, teamKey: g[0].teamKey }));
    return { clarify: `Which ${claim.player}: ${options.map((o) => o.label).join(" or ")}?`, pending: { field: "player", options } };
  }
  const chosen = (famous ?? groups[0])[0];
  // Every spelling of this player the sources use, so both can settle the market.
  const aliases = dir
    .filter((p) => p.teamKey === chosen.teamKey && normalize(p.name) !== normalize(chosen.name) && matchPlayer([{ name: chosen.name }], { name: p.name }) === 0)
    .map((p) => p.name);
  return { ok: { name: chosen.name, teamKey: chosen.teamKey, aliases: [...new Set(aliases)] } };
}

function resolveTeam(name: string, field: "team" | "opponent", extra: { key: string; name: string }[]): Resolved<string> {
  const found = findTeams(name, extra);
  if (!found.length) return { refuse: `I don't know a team called "${name}". I cover the ${COVERED}.` };
  if (found.length > 1) {
    const options = found.slice(0, 4).map((t) => ({ label: t.name, name: t.name, teamKey: t.key }));
    return { clarify: `Which ${name}: ${options.map((o) => o.label).join(" or ")}?`, pending: { field, options } };
  }
  return { ok: found[0].key };
}

// ---------- the market itself ----------

const STAT_LABEL: Record<string, [string, string]> = {
  goals: ["goal", "goals"], assists: ["assist", "assists"], yellow: ["yellow card", "yellow cards"], red: ["red card", "red cards"],
  own_goals: ["own goal", "own goals"], shots: ["shot", "shots"], shots_on_target: ["shot on target", "shots on target"],
  fouls: ["foul", "fouls"], fouls_won: ["foul won", "fouls won"], offsides: ["offside", "offsides"], saves: ["save", "saves"],
  minutes: ["minute played", "minutes played"], corners: ["corner", "corners"], possession: ["% possession", "% possession"],
  tackles: ["tackle", "tackles"], passes: ["pass", "passes"], booked: ["card", "cards"],
};

const label = (stat: string, n: number) => (n === 1 ? STAT_LABEL[stat][0] : STAT_LABEL[stat][1]);
/** "2+ goals", "exactly 2 goals", "2 or fewer goals". */
const short = (op: Op, n: number, stat: string) => (op === "gte" ? `${n}+ ${label(stat, n)}` : op === "eq" ? `exactly ${n} ${label(stat, n)}` : `${n} or fewer ${label(stat, n)}`);
/** "at least 2 goals", "exactly 2 goals", "at most 2 goals". */
const words = (op: Op, n: number, stat: string) => `${op === "gte" ? "at least" : op === "eq" ? "exactly" : "at most"} ${n} ${label(stat, n)}`;

function buildSpec(claim: ParsedClaim, f: Fixture, teamKey: string | undefined, player: PlayerRef | undefined): MarketSpec | { refuse: string } {
  const op = (claim.op ?? "gte") as Op;
  switch (claim.kind) {
    case "season":
      return { refuse: "That's a season-long claim." }; // drafted by seasonDraft.ts, never here
    case "team_win":
    case "clean_sheet":
      return { kind: claim.kind, teamKey: teamKey! };
    case "draw":
    case "both_teams_score":
      return { kind: claim.kind };
    case "scoreline": {
      if (claim.teamGoals === undefined || claim.opponentGoals === undefined) return { refuse: "Tell me the exact score, like \"Arsenal 2-1 Chelsea\"." };
      const home = teamKey === f.away.key ? claim.opponentGoals : claim.teamGoals;
      const away = teamKey === f.away.key ? claim.teamGoals : claim.opponentGoals;
      return { kind: "scoreline", home, away };
    }
    case "total_goals":
      if (claim.n === undefined) return { refuse: "How many goals? Say something like \"over 2.5 goals\"." };
      return { kind: "total_goals", op, n: claim.n };
    case "team_stat": {
      if (!claim.stat || !(TEAM_STATS as readonly string[]).includes(claim.stat)) return { refuse: "Which stat? Corners, shots, cards, fouls, offsides, saves, possession, tackles or passes." };
      if (claim.n === undefined) return { refuse: `How many ${claim.stat}?` };
      return { kind: "team_stat", teamKey: claim.matchTotal ? "both" : teamKey!, stat: claim.stat as TeamStatName, op, n: claim.n };
    }
    case "half_time":
      return { kind: "half_time", result: claim.result === "draw" ? "draw" : teamKey! };
    case "goal_before":
      if (!claim.minute) return { refuse: "Before which minute?" };
      return { kind: "goal_before", minute: claim.minute };
    case "player_stat": {
      const stat = claim.stat ?? "goals";
      if (!(PLAYER_STATS as readonly string[]).includes(stat)) return { refuse: `"${stat}" isn't a player stat I can settle.` };
      return { kind: "player_stat", player: player!, stat: stat as PlayerStatName, op, n: claim.n ?? 1 };
    }
    case "unbeaten":
      // Not losing is exactly the other team not winning: the NO side of their win market.
      return { kind: "team_win", teamKey: teamKey === f.home.key ? f.away.key : f.home.key };
    case "win_by":
      if (!claim.n) return { refuse: "Win by how many goals?" };
      return { kind: "win_by", teamKey: teamKey!, n: claim.n };
    case "player_starts":
    case "player_plays":
    case "first_scorer":
      return { kind: claim.kind, player: player! };
  }
}

function describe(spec: MarketSpec, f: Fixture): { question: string; rule: string } {
  const name = (k: string) => (k === f.home.key ? f.home.name : k === f.away.key ? f.away.name : teamName(k));
  const other = (k: string) => (k === f.home.key ? f.away.name : f.home.name);
  const match = `${f.home.name} v ${f.away.name}`;
  const ninety = "in 90 minutes plus stoppage";
  const noPlay = "Void if the player doesn't play.";
  switch (spec.kind) {
    case "team_win":
      return { question: `Will ${name(spec.teamKey)} beat ${other(spec.teamKey)}?`, rule: `YES if ${name(spec.teamKey)} beat ${other(spec.teamKey)} ${ninety}. A draw is NO.` };
    case "win_by":
      return { question: `Will ${name(spec.teamKey)} beat ${other(spec.teamKey)} by ${spec.n}+ goals?`, rule: `YES if ${name(spec.teamKey)} win by at least ${spec.n} ${label("goals", spec.n)} ${ninety}.` };
    case "draw":
      return { question: `Will ${match} end in a draw?`, rule: `YES if the score is level after 90 minutes plus stoppage.` };
    case "scoreline":
      return { question: `Will it finish ${f.home.name} ${spec.home}-${spec.away} ${f.away.name}?`, rule: `YES if the score after 90 minutes plus stoppage is exactly ${f.home.name} ${spec.home}-${spec.away} ${f.away.name}.` };
    case "total_goals":
      return { question: `Will ${match} have ${short(spec.op, spec.n, "goals")}?`, rule: `YES if the match has ${words(spec.op, spec.n, "goals")} ${ninety}, both teams together. Own goals count.` };
    case "both_teams_score":
      return { question: `Will both teams score in ${match}?`, rule: `YES if both teams score ${ninety}.` };
    case "clean_sheet":
      return { question: `Will ${name(spec.teamKey)} keep a clean sheet against ${other(spec.teamKey)}?`, rule: `YES if ${other(spec.teamKey)} don't score ${ninety}.` };
    case "team_stat":
      return spec.teamKey === "both"
        ? { question: `Will ${match} have ${short(spec.op, spec.n, spec.stat)} in total?`, rule: `YES if both teams together have ${words(spec.op, spec.n, spec.stat)} ${ninety}.` }
        : { question: `Will ${name(spec.teamKey)} have ${short(spec.op, spec.n, spec.stat)} against ${other(spec.teamKey)}?`, rule: `YES if ${name(spec.teamKey)} have ${words(spec.op, spec.n, spec.stat)} ${ninety}.` };
    case "half_time":
      return spec.result === "draw"
        ? { question: `Will ${match} be level at half time?`, rule: "YES if the score is level at half time." }
        : { question: `Will ${name(spec.result)} lead at half time against ${other(spec.result)}?`, rule: `YES if ${name(spec.result)} lead at half time.` };
    case "goal_before":
      return { question: `Will there be a goal before minute ${spec.minute} in ${match}?`, rule: `YES if either team scores before minute ${spec.minute} of the match clock. Stoppage time counts at minute 45 or 90.` };
    case "player_starts":
      return { question: `Will ${spec.player.name} start against ${other(spec.player.teamKey)}?`, rule: `YES if ${spec.player.name} is in the starting XI. NO if on the bench or not in the squad.` };
    case "player_plays":
      return { question: `Will ${spec.player.name} play against ${other(spec.player.teamKey)}?`, rule: `YES if ${spec.player.name} starts or comes on as a substitute. NO if they stay on the bench or aren't in the squad.` };
    case "first_scorer":
      return { question: `Will ${spec.player.name} score the first goal in ${match}?`, rule: `YES if ${spec.player.name} scores the first goal of the match ${ninety}. Own goals are skipped. ${noPlay}` };
    case "player_stat": {
      const p = spec.player.name;
      const vs = `against ${other(spec.player.teamKey)}`;
      if (spec.stat === "goals") {
        const q = spec.op === "gte" && spec.n === 1 ? `Will ${p} score ${vs}?` : `Will ${p} score ${short(spec.op, spec.n, "goals")} ${vs}?`;
        return { question: q, rule: `YES if ${p} scores ${words(spec.op, spec.n, "goals")} ${ninety}. Penalties count, own goals don't. ${noPlay}` };
      }
      if (spec.stat === "booked") {
        return { question: `Will ${p} get booked ${vs}?`, rule: `YES if ${p} gets a yellow or red card ${ninety}. ${noPlay}` };
      }
      return { question: `Will ${p} have ${short(spec.op, spec.n, spec.stat)} ${vs}?`, rule: `YES if ${p} has ${words(spec.op, spec.n, spec.stat)} ${ninety}. ${noPlay}` };
    }
  }
}

const SOURCE_NAME = { espn: "ESPN", fpl: "Fantasy Premier League" } as const;

export async function draftMarket(claim: ParsedClaim, ctx: DraftCtx, deps: DraftDeps): Promise<DraftOutcome> {
  // "Arsenal will win the league" is about the season, never Arsenal's next match.
  if (claim.kind === "season") return draftSeason(claim, ctx, deps.season, ctx.matchday ? MATCHDAY_LIQUIDITY : CIRCLE_LIQUIDITY);
  const now = ctx.nowUtc;
  const days = targetDays(claim.when, now, ctx.userTz);
  const from = days ? new Date(Math.max(now.getTime(), Date.parse(`${days[0]}T00:00:00Z`) - DAY)) : now;
  const to = days ? new Date(Date.parse(`${days.at(-1)}T00:00:00Z`) + 2 * DAY) : new Date(now.getTime() + 7 * DAY);
  const upcoming = (await deps.espn.getFixtures(from, to)).filter(
    (f) => f.status === "scheduled" && f.kickoffUtc > now && leagueFor(f.league) && (!days || days.includes(localDate(f.kickoffUtc, ctx.userTz))),
  );
  const extraTeams = upcoming.flatMap((f) => [f.home, f.away]);

  // Who the claim is about.
  const isPlayer = claim.kind === "player_stat" || claim.kind === "player_starts" || claim.kind === "player_plays" || claim.kind === "first_scorer";
  let player: PlayerRef | undefined;
  let teamKey: string | undefined;
  let opponentKey: string | undefined;
  if (isPlayer) {
    if (!claim.player) return { refuse: "Which player?" };
    const r = await resolvePlayer(claim, ctx, deps, extraTeams);
    if (!("ok" in r)) return r;
    player = r.ok;
    teamKey = player.teamKey;
  } else {
    if (!claim.team && !claim.opponent && claim.player) {
      // "Raya keeps a clean sheet": a team claim said through one of its players.
      const r = await resolvePlayer(claim, ctx, deps, extraTeams);
      if (!("ok" in r)) return r;
      teamKey = r.ok.teamKey;
    } else if (!claim.team && !claim.opponent) return { refuse: "Which match? Name a team." };
    if (claim.team) {
      const r = resolveTeam(claim.team, "team", extraTeams);
      if (!("ok" in r)) return r;
      teamKey = r.ok;
    }
    if (claim.opponent) {
      const r = resolveTeam(claim.opponent, "opponent", extraTeams);
      if (!("ok" in r)) return r;
      opponentKey = r.ok;
    }
    if (!teamKey) [teamKey, opponentKey] = [opponentKey, undefined];
  }
  const side = (f: Fixture, k: string) => f.home.key === k || f.away.key === k;
  const f = upcoming
    .filter((x) => side(x, teamKey!) && (!opponentKey || side(x, opponentKey)))
    .sort((a, b) => a.kickoffUtc.getTime() - b.kickoffUtc.getTime())[0];
  if (!f) {
    const who = opponentKey ? `${teamName(teamKey!)} v ${teamName(opponentKey)}` : `${teamName(teamKey!)} match`;
    const span = !days ? "in the next 7 days" : days.length > 1 ? "this weekend" : `on ${localKickoff(new Date(`${days[0]}T12:00:00Z`), ctx.userTz).split(",")[0]}`;
    return { refuse: `No ${who} ${span} in the ${COVERED}.` };
  }

  const spec = buildSpec(claim, f, teamKey, player);
  if ("refuse" in spec) return spec;
  const league = leagueFor(f.league)!;
  const sources = sourcesFor(league.id, statFor(spec));
  if (!sources.length) return { refuse: `Our ${league.name} data doesn't carry that stat, so I can't settle it. Try goals, cards or the result.` };

  const providerIds: MatchSubject["fixture"]["providerIds"] = { espn: f.providerIds.espn };
  if (sources.includes("fpl")) {
    const twin = deps.fpl && (await deps.fpl.getFixtures(new Date(f.kickoffUtc.getTime() - DAY), new Date(f.kickoffUtc.getTime() + DAY))).find((x) => x.key === f.key);
    if (!twin) return { refuse: `I couldn't confirm ${f.home.name} v ${f.away.name} with our second source yet. Try again in a bit.` };
    providerIds.fpl = twin.providerIds.fpl;
  }

  const { question, rule } = describe(spec, f);
  const settledBy = sources.map((s) => SOURCE_NAME[s]).join(" and ");
  const ruleText = `${rule} Extra time and penalty shootouts don't count. Match: ${f.home.name} v ${f.away.name}, ${localKickoff(f.kickoffUtc, ctx.userTz)}. Void if the match is postponed or abandoned. Settled by ${settledBy}.`;

  let p0Bps = 5000;
  if (deps.price) {
    try {
      p0Bps = await deps.price(spec, f);
    } catch {
      p0Bps = 5000; // odds are a starting point; a pricing failure never blocks a market
    }
  }

  const subject: MatchSubject = { fixture: { key: f.key, league: f.league, providerIds, kickoffUtc: f.kickoffUtc.toISOString() }, spec };
  return {
    draft: {
      circleId: ctx.circleId,
      creatorId: ctx.creatorId,
      question,
      kind: spec.kind,
      subject,
      ruleText,
      sourceMode: sources.length >= 2 ? "dual" : "single",
      closeAt: f.kickoffUtc,
      liquidity: ctx.matchday ? MATCHDAY_LIQUIDITY : CIRCLE_LIQUIDITY,
      p0Bps,
    },
  };
}
