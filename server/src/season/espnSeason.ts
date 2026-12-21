// ESPN's public API (no key) for season-long markets: league tables, the fixtures left, and each
// side's Champions League results. One source settles these markets: ESPN's official table rank.
import { teamKey } from "../football/names.js";
import type { FetchJson } from "../football/types.js";
import type { CupStatus, CupTeam, Fixturette, TableRow } from "./model.js";

const SITE = "https://site.api.espn.com/apis/site/v2/sports/soccer";
const TABLES = "https://site.api.espn.com/apis/v2/sports/soccer";
const HOUR = 3_600_000;
export const UCL = "uefa.champions";
/** Champions League league phase: 8 games each; the top 24 go through to the knockouts. */
const LEAGUE_PHASE_GAMES = 8;
const LEAGUE_PHASE_THROUGH = 24;

export type SeasonRow = TableRow & { espnId: string };
export type Remaining = Fixturette & { id: string; kickoffUtc: Date };

const statOf = (e: any, name: string) => Number(e.stats?.find((s: any) => s.name === name)?.value ?? 0);

export class EspnSeason {
  constructor(private fetchJson: FetchJson) {}

  private standings(league: string) {
    return this.fetchJson(`${TABLES}/${league}/standings`, { ttlMs: 10 * 60_000 });
  }

  async table(league: string): Promise<SeasonRow[]> {
    const j = await this.standings(league);
    const entries: any[] = j?.children?.[0]?.standings?.entries ?? j?.standings?.entries ?? [];
    return entries
      .map((e) => ({
        teamKey: teamKey(e.team.displayName),
        name: e.team.displayName as string,
        played: statOf(e, "gamesPlayed"),
        points: statOf(e, "points"),
        gf: statOf(e, "pointsFor"),
        ga: statOf(e, "pointsAgainst"),
        rank: statOf(e, "rank"),
        espnId: String(e.team.id),
      }))
      .sort((a, b) => a.rank - b.rank);
  }

  /** The season ESPN's table is for: year it starts and "2026-27". */
  async year(league: string): Promise<{ year: number; label: string } | undefined> {
    const y = Number((await this.standings(league))?.season?.year);
    return Number.isFinite(y) && y > 0 ? { year: y, label: `${y}-${String((y + 1) % 100).padStart(2, "0")}` } : undefined;
  }

  /** League games not yet played, between two teams in the table, each once. */
  async remaining(league: string): Promise<Remaining[]> {
    const table = await this.table(league);
    const inTable = new Set(table.map((r) => r.teamKey));
    const out = new Map<string, Remaining>();
    for (const r of table) {
      const sched = await this.fetchJson(`${SITE}/${league}/teams/${r.espnId}/schedule?fixture=true`, { ttlMs: HOUR });
      for (const e of sched?.events ?? []) {
        const c = e.competitions?.[0];
        if (!c || c.status?.type?.completed || out.has(String(e.id))) continue;
        const side = (h: string) => c.competitors.find((x: any) => x.homeAway === h);
        const home = teamKey(side("home").team.displayName);
        const away = teamKey(side("away").team.displayName);
        if (!inTable.has(home) || !inTable.has(away)) continue;
        out.set(String(e.id), { id: String(e.id), home, away, kickoffUtc: new Date(e.date ?? c.date) });
      }
    }
    return [...out.values()];
  }

  /**
   * When betting stops. A league: when its final round starts (games in the last two days of the
   * season). The Champions League: the end of its season; the resolver brings it forward to the
   * final's kickoff once a side is in it.
   */
  async closeAt(league: string): Promise<Date | undefined> {
    if (league === UCL) {
      const sb = await this.fetchJson(`${SITE}/${UCL}/scoreboard`, { ttlMs: HOUR });
      const end = sb?.leagues?.[0]?.season?.endDate;
      return end ? new Date(end) : undefined;
    }
    const left = await this.remaining(league);
    if (!left.length) return undefined;
    const last = Math.max(...left.map((f) => f.kickoffUtc.getTime()));
    const finalRound = left.map((f) => f.kickoffUtc.getTime()).filter((t) => t >= last - 2 * 24 * HOUR);
    return new Date(Math.min(...finalRound));
  }

  private async uclRow(team: string) {
    const table = await this.table(UCL);
    return { table, row: table.find((r) => r.teamKey === team) };
  }

  private leaguePhaseOver(table: SeasonRow[]) {
    return table.length > 0 && table.every((r) => r.played >= LEAGUE_PHASE_GAMES);
  }

  /** Where a side stands in the Champions League, or undefined if it isn't in it this season. */
  async cupStatus(team: string): Promise<CupStatus | undefined> {
    const { table, row } = await this.uclRow(team);
    if (!row) return undefined;
    const season = (await this.year(UCL))?.year;
    const sched = await this.fetchJson(`${SITE}/${UCL}/teams/${row.espnId}/schedule`, { ttlMs: 10 * 60_000 });
    for (const e of sched?.events ?? []) {
      const c = e.competitions?.[0];
      if (!c?.status?.type?.completed) continue;
      // The schedule can still list last season's games: only this season's count.
      if (e.season?.year !== undefined && e.season.year !== season) continue;
      const me = c.competitors.find((x: any) => String(x.team.id) === row.espnId);
      if (!me) continue;
      if (e.season?.slug === "final") return me.winner ? "won" : "out";
      // Only a two-legged tie's deciding leg knocks a side out; ESPN's note names who went through.
      const decider = (c.notes ?? []).some((n: any) => /\badvance\b/i.test(String(n.headline ?? n.text ?? "")));
      if (decider && me.advance === false) return "out";
    }
    if (this.leaguePhaseOver(table) && row.rank > LEAGUE_PHASE_THROUGH) return "out";
    return "alive";
  }

  /** Every side in it, with goals per game, for pricing. Knockout exits show once the side's market settles. */
  async cupTeams(): Promise<CupTeam[]> {
    const table = await this.table(UCL);
    const over = this.leaguePhaseOver(table);
    return table.map((r) => ({
      teamKey: r.teamKey,
      gfPerGame: r.played ? r.gf / r.played : 0,
      gaPerGame: r.played ? r.ga / r.played : 0,
      alive: !(over && r.rank > LEAGUE_PHASE_THROUGH),
    }));
  }

  /** Knockout rounds a side still has to win: play-off (unless top 8), last 16, quarters, semis, final. */
  async cupRoundsLeft(team: string): Promise<number> {
    const { row } = await this.uclRow(team);
    return row && row.rank <= 8 ? 4 : 5;
  }

  /** Kickoff of the final, once this side is in it. */
  async finalKickoff(team: string): Promise<Date | undefined> {
    const { row } = await this.uclRow(team);
    if (!row) return undefined;
    const sched = await this.fetchJson(`${SITE}/${UCL}/teams/${row.espnId}/schedule?fixture=true`, { ttlMs: HOUR });
    const season = (await this.year(UCL))?.year;
    const f = (sched?.events ?? []).find((e: any) => e.season?.slug === "final" && (e.season.year === undefined || e.season.year === season));
    return f ? new Date(f.date) : undefined;
  }
}
