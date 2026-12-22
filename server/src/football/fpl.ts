// Fantasy Premier League's public API (no key). Premier League only. Second source for goals,
// own goals, cards, saves, starts and minutes; its assists follow fantasy rules, so assists stay
// single-source (docs/spikes/S2.md).
import { matchPlayer, slug, teamKey } from "./names.js";
import type { PlayerRates } from "../pricing/player.js";
import type { PlayerRef } from "../resolver/rules.js";
import type { FetchJson, Fixture, FootballProvider, Lineup, MatchStats, PlayerStat } from "./types.js";

const BASE = "https://fantasy.premierleague.com/api";
const DAY_MS = 86_400_000;

export class FplProvider implements FootballProvider {
  readonly id = "fpl";
  readonly leagues = ["eng.1"];
  constructor(private fetchJson: FetchJson) {}

  private bootstrap() {
    return this.fetchJson(`${BASE}/bootstrap-static/`, { ttlMs: 6 * 60 * 60 * 1000, staleOk: true });
  }

  private async teamOf(id: number) {
    const t = (await this.bootstrap())?.teams.find((x: any) => x.id === id);
    return { key: teamKey(t.name), name: t.name as string };
  }

  private async toFixture(f: any): Promise<Fixture> {
    const home = await this.teamOf(f.team_h);
    const away = await this.teamOf(f.team_a);
    const kickoffUtc = new Date(f.kickoff_time);
    const status = !f.kickoff_time ? "postponed" : f.finished || f.finished_provisional ? "finished" : f.started ? "live" : "scheduled";
    return {
      key: `${home.key}|${away.key}|${kickoffUtc.toISOString().slice(0, 10)}`,
      league: "eng.1",
      providerIds: { fpl: `${f.event}:${f.id}` },
      home,
      away,
      kickoffUtc,
      status,
      score90: status === "finished" ? { home: f.team_h_score, away: f.team_a_score } : undefined,
    };
  }

  async getFixtures(fromUtc: Date, toUtc: Date): Promise<Fixture[]> {
    const boot = await this.bootstrap();
    if (!boot) return [];
    const weeks = boot.events.filter((e: any) => {
      const t = Date.parse(e.deadline_time);
      return t <= toUtc.getTime() && t >= fromUtc.getTime() - 10 * DAY_MS;
    });
    const out: Fixture[] = [];
    for (const w of weeks) {
      for (const f of (await this.fetchJson(`${BASE}/fixtures/?event=${w.id}`, { ttlMs: 60_000, staleOk: true })) ?? []) {
        if (!f.kickoff_time) continue;
        const k = Date.parse(f.kickoff_time);
        if (k >= fromUtc.getTime() && k <= toUtc.getTime()) out.push(await this.toFixture(f));
      }
    }
    return out;
  }

  private async raw(providerId: string) {
    const [gw, id] = providerId.split(":").map(Number);
    const fixtures = await this.fetchJson(`${BASE}/fixtures/?event=${gw}`, { ttlMs: 60_000 });
    const f = fixtures?.find((x: any) => x.id === id);
    return f ? { gw, f } : undefined;
  }

  async getFixture(providerId: string): Promise<Fixture | null> {
    const got = await this.raw(providerId);
    return got ? this.toFixture(got.f) : null;
  }

  /** Every Premier League player with name, short name and team, from one cached request. */
  async squads(): Promise<{ playerKey: string; name: string; shortName: string; teamKey: string; seasonGoals: number; photo?: string; popularity: number }[]> {
    const boot = await this.bootstrap();
    if (!boot) return [];
    const out = [];
    for (const e of boot.elements) {
      const team = await this.teamOf(e.team);
      const name = `${e.first_name} ${e.second_name}`;
      out.push({ playerKey: `${team.key}:${slug(name)}`, name, shortName: e.web_name as string, teamKey: team.key, seasonGoals: Number(e.goals_scored ?? 0), popularity: Number(e.selected_by_percent ?? 0) || 0, ...(e.code ? { photo: String(e.code) } : {}) });
    }
    return out;
  }

  /**
   * A player's season so far for opening odds: goals or assists with FPL's expected figure, minutes,
   * their team's finished matches, and the chance they play (FPL injury news).
   */
  async seasonRates(ref: PlayerRef, stat: "goals" | "assists"): Promise<PlayerRates | undefined> {
    const boot = await this.bootstrap();
    if (!boot) return undefined;
    const team = boot.teams.find((t: any) => teamKey(t.name) === ref.teamKey);
    if (!team) return undefined;
    const squad = boot.elements.filter((e: any) => e.team === team.id);
    const i = matchPlayer(squad.map((e: any) => ({ name: `${e.first_name} ${e.second_name}`, shortName: e.web_name })), ref);
    if (i === undefined) return undefined;
    const e = squad[i];
    const fixtures = (await this.fetchJson(`${BASE}/fixtures/`, { ttlMs: 60 * 60 * 1000 })) ?? [];
    const teamGames = fixtures.filter((f: any) => f.finished && (f.team_h === team.id || f.team_a === team.id)).length;
    // No percentage means no news: fit unless FPL marks them injured, suspended or gone.
    const availability = e.chance_of_playing_next_round !== null && e.chance_of_playing_next_round !== undefined
      ? Number(e.chance_of_playing_next_round) / 100
      : e.status === "a" || e.status === "d" ? 1 : 0;
    return {
      count: Number(stat === "goals" ? e.goals_scored : e.assists) || 0,
      expected: Number(stat === "goals" ? e.expected_goals : e.expected_assists) || 0,
      minutes: Number(e.minutes) || 0,
      teamGames,
      availability,
    };
  }

  async getPlayerStats(providerId: string): Promise<PlayerStat[] | null> {
    const got = await this.raw(providerId);
    const boot = await this.bootstrap();
    if (!got || !boot) return null;
    const live = await this.fetchJson(`${BASE}/event/${got.gw}/live/`, { ttlMs: 60_000 });
    const count = (identifier: string, element: number) => {
      const s = got.f.stats.find((x: any) => x.identifier === identifier);
      return [...(s?.h ?? []), ...(s?.a ?? [])].find((x: any) => x.element === element)?.value ?? 0;
    };
    const out: PlayerStat[] = [];
    for (const e of boot.elements) {
      if (e.team !== got.f.team_h && e.team !== got.f.team_a) continue;
      const le = live?.elements.find((x: any) => x.id === e.id);
      const minutes = le?.explain.find((x: any) => x.fixture === got.f.id)?.stats.find((s: any) => s.identifier === "minutes")?.value ?? 0;
      const team = await this.teamOf(e.team);
      const name = `${e.first_name} ${e.second_name}`;
      out.push({
        playerKey: `${team.key}:${slug(name)}`,
        name,
        shortName: e.web_name,
        teamKey: team.key,
        // FPL reports starts per gameweek; with one match a week that is this match.
        started: minutes > 0 ? (le?.starts ?? 0) > 0 : false,
        played: minutes > 0,
        minutes,
        goals: count("goals_scored", e.id),
        penaltyGoals: null,
        ownGoals: count("own_goals", e.id),
        assists: count("assists", e.id),
        yellow: count("yellow_cards", e.id),
        red: count("red_cards", e.id),
        shots: null,
        shotsOnTarget: null,
        foulsCommitted: null,
        foulsWon: null,
        offsides: null,
        saves: count("saves", e.id),
      });
    }
    return out;
  }

  async getMatchStats(providerId: string): Promise<MatchStats | null> {
    const f = await this.getFixture(providerId);
    const players = await this.getPlayerStats(providerId);
    if (!f || !players) return null;
    const team = (key: string, goals: number) => ({
      teamKey: key,
      goals,
      corners: null,
      shots: null,
      shotsOnTarget: null,
      fouls: null,
      offsides: null,
      yellow: players.filter((p) => p.teamKey === key).reduce((s, p) => s + p.yellow, 0),
      red: players.filter((p) => p.teamKey === key).reduce((s, p) => s + p.red, 0),
      saves: players.filter((p) => p.teamKey === key).reduce((s, p) => s + (p.saves ?? 0), 0),
      possessionPct: null,
      tackles: null,
      passes: null,
    });
    return { players, teams: [team(f.home.key, f.score90?.home ?? 0), team(f.away.key, f.score90?.away ?? 0)], events: null };
  }

  async getLineups(providerId: string): Promise<Lineup | null> {
    const players = await this.getPlayerStats(providerId);
    if (!players) return null;
    return {
      starters: players.filter((p) => p.started).map((p) => p.playerKey),
      subsUsed: players.filter((p) => !p.started && p.played).map((p) => p.playerKey),
      unused: players.filter((p) => !p.played).map((p) => p.playerKey),
    };
  }
}
