// Season-long claims become season markets (owner, 2026-12-21): "Arsenal will win the league",
// top four, relegation, "finish above", and the Champions League winner. A claim the table has
// already decided is refused: a market whose answer is known is free money, not a bet.
import { leagueFor } from "../football/leagues.js";
import { findTeams, normalize } from "../football/names.js";
import type { MarketDraft } from "../markets/service.js";
import { toBps } from "../pricing/opening.js";
import type { SeasonSubject } from "../resolver/rules.js";
import { UCL } from "../season/espnSeason.js";
import {
  RELEGATION_PLACES, cupChance, decideCup, decideLeague, simulateLeague,
  type CupStatus, type CupTeam, type Fixturette, type SeasonSpec, type TableRow,
} from "../season/model.js";
import type { ParsedClaim } from "./claim.js";

/** Season data the draft (and the resolver) reads; season/espnSeason.ts is the real one. */
export type SeasonDeps = {
  table(league: string): Promise<TableRow[]>;
  remaining(league: string): Promise<Fixturette[]>;
  closeAt(league: string): Promise<Date | undefined>;
  year(league: string): Promise<{ year: number; label: string } | undefined>;
  cupStatus(teamKey: string): Promise<CupStatus | undefined>;
  cupTeams(): Promise<CupTeam[]>;
  cupRoundsLeft(teamKey: string): Promise<number>;
};

/** Leagues with a relegation play-off place above the automatic ones. */
const PLAYOFF = new Set(["ger.1", "fra.1"]);

export const DOMESTIC = ["eng.1", "esp.1", "ita.1", "ger.1", "fra.1"];

const COMPETITIONS: [RegExp, string][] = [
  [/^(premier league|epl|prem)$/, "eng.1"],
  [/^(la ?liga)$/, "esp.1"],
  [/^serie a$/, "ita.1"],
  [/^bundesliga$/, "ger.1"],
  [/^ligue (1|un)$/, "fra.1"],
  [/^(champions league|ucl)$/, UCL],
];

/** The league a competition names, "domestic" for "the league"/"the title"/nothing. */
function competitionOf(text: string | undefined): string | "domestic" | undefined {
  const t = normalize(text ?? "");
  if (!t || t === "league" || t === "title" || t === "league title") return "domestic";
  return COMPETITIONS.find(([re]) => re.test(t))?.[1];
}

type Out = { draft: MarketDraft } | { refuse: string } | { clarify: string; pending: { field: "team" | "opponent"; options: { label: string; name: string; teamKey: string }[] } };

function pick(name: string, rows: TableRow[], field: "team" | "opponent"): { row: TableRow } | Exclude<Out, { draft: MarketDraft }> | undefined {
  const found = findTeams(name, rows.map((r) => ({ key: r.teamKey, name: r.name }))).filter((t) => rows.some((r) => r.teamKey === t.key));
  if (!found.length) return undefined;
  if (found.length > 1) {
    const options = found.slice(0, 4).map((t) => ({ label: t.name, name: t.name, teamKey: t.key }));
    return { clarify: `Which ${name}: ${options.map((o) => o.label).join(" or ")}?`, pending: { field, options } };
  }
  return { row: rows.find((r) => r.teamKey === found[0].key)! };
}

const SOURCE_NOTE = "Settled by ESPN's official table.";

export async function draftSeason(
  claim: ParsedClaim,
  ctx: { circleId: string | null; creatorId: string | null; matchday?: boolean },
  season: SeasonDeps | undefined,
  liquidity: bigint,
): Promise<Out> {
  if (!season) return { refuse: "I can't make season-long markets right now. Try a claim about a single match." };
  const outcome = claim.outcome ?? "champion";
  const comp = competitionOf(claim.competition);
  if (!comp) return { refuse: `I don't cover "${claim.competition}". Season markets cover the top five leagues and the Champions League.` };
  if (comp === UCL && outcome !== "champion") return { refuse: "Champions League markets are on who wins it. Try the league table for top four or relegation." };
  if (!claim.team) return { refuse: "Which team?" };

  // Find the team's league: the one named, or whichever top-five table has them.
  const leagues = comp === "domestic" ? DOMESTIC : [comp];
  let league: string | undefined;
  let table: TableRow[] = [];
  let me: TableRow | undefined;
  for (const l of leagues) {
    const t = await season.table(l);
    const got = pick(claim.team, t, "team");
    if (!got) continue;
    if (!("row" in got)) return got;
    [league, table, me] = [l, t, got.row];
    break;
  }
  if (!league || !me) {
    const where = comp === "domestic" ? "any top-five league table" : `the ${leagueFor(comp)?.name} table`;
    return { refuse: `I can't find "${claim.team}" in ${where} this season.` };
  }

  const year = await season.year(league);
  const closeAt = await season.closeAt(league);
  if (!year || !closeAt || closeAt.getTime() <= Date.now() - 60_000) return { refuse: `The ${leagueFor(league)!.name} season isn't open for markets right now.` };
  const name = leagueFor(league)!.name;
  // "the Premier League", but "La Liga", "Serie A", "the Bundesliga", "Ligue 1".
  const the = /^(Premier League|Champions League|Bundesliga)$/.test(name) ? `the ${name}` : name;

  let spec: SeasonSpec = { kind: "season", league, outcome, teamKey: me.teamKey };
  let question: string;
  let rule: string;
  let p: number;

  if (league === UCL) {
    const status = await season.cupStatus(me.teamKey);
    if (status === "out") return { refuse: `${me.name} are already out of the Champions League.` };
    if (decideCup(status ?? "alive") !== "unknown") return { refuse: `That's already settled: ${me.name} won it.` };
    question = `Will ${me.name} win the Champions League ${year.label}?`;
    rule = `YES if ${me.name} win the ${year.label} Champions League final; extra time and penalties count. NO as soon as they're knocked out. The market closes at the final's kickoff. ${SOURCE_NOTE.replace("official table", "results")}`;
    p = cupChance(me.teamKey, await season.cupTeams(), await season.cupRoundsLeft(me.teamKey));
  } else {
    let other: TableRow | undefined;
    if (outcome === "above") {
      if (!claim.opponent) return { refuse: "Finish above who?" };
      const got = pick(claim.opponent, table, "opponent");
      if (!got) return { refuse: `${claim.opponent} aren't in the same league as ${me.name}, so I can't compare them in one table.` };
      if (!("row" in got)) return got;
      other = got.row;
      if (other.teamKey === me.teamKey) return { refuse: "That's the same team twice." };
      spec = { ...spec, otherKey: other.teamKey };
    }
    const remaining = await season.remaining(league);
    const opts = { relegation: RELEGATION_PLACES[league] ?? 3 };
    const decided = decideLeague(spec, table, remaining, opts);
    if (decided !== "unknown") return { refuse: `That's already settled in the table: it's a ${decided.toUpperCase()}.` };
    const finalTable = `the final ${year.label} ${name} table`;
    const tail = `The league's own tiebreakers apply. Settles as soon as the table makes it certain. The market closes when the final round starts. ${SOURCE_NOTE}`;
    switch (outcome) {
      case "champion":
        question = `Will ${me.name} win ${the} ${year.label}?`;
        rule = `YES if ${me.name} finish 1st in ${finalTable}. ${tail}`;
        break;
      case "top4":
        question = `Will ${me.name} finish in the ${name} top four?`;
        rule = `YES if ${me.name} finish 1st to 4th in ${finalTable}. ${tail}`;
        break;
      case "relegated":
        question = `Will ${me.name} be relegated this season?`;
        rule = `YES if ${me.name} finish in the bottom ${opts.relegation} (the automatic relegation places) of ${finalTable}${PLAYOFF.has(league) ? "; the relegation play-off place is not relegated" : ""}. ${tail}`;
        break;
      case "above":
        question = `Will ${me.name} finish above ${other!.name} in ${the}?`;
        rule = `YES if ${me.name} finish higher than ${other!.name} in ${finalTable}. ${tail}`;
        break;
    }
    p = simulateLeague(spec, table, remaining, opts);
  }

  const subject: SeasonSubject = { season: { league, year: year.year, label: year.label }, spec };
  return {
    draft: {
      circleId: ctx.circleId,
      creatorId: ctx.creatorId,
      question: question!,
      kind: "season",
      subject,
      ruleText: rule!,
      sourceMode: "single",
      closeAt,
      liquidity,
      p0Bps: toBps(p!),
    },
  };
}
