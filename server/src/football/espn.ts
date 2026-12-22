// ESPN's public site API (no key). Primary source for every league; the only one for non-EPL
// leagues and for shots, corners, fouls, offsides and possession (docs/spikes/S2.md).
import { normalize, slug, teamKey } from "./names.js";
import { lineFromPickcenter, type MatchLine } from "../pricing/bookmaker.js";
import type { FetchJson, Fixture, FixtureStatus, FootballProvider, Lineup, MatchEvent, MatchStats, PlayerStat, TeamStat } from "./types.js";

const BASE = "https://site.api.espn.com/apis/site/v2/sports/soccer";
const DAY_MS = 86_400_000;

function status(name: string): FixtureStatus {
  // A delayed kickoff still gets played, so only a real postponement voids markets.
  if (/POSTPONED/.test(name)) return "postponed";
  if (/DELAYED/.test(name)) return "scheduled";
  if (/ABANDONED|CANCELED|CANCELLED|SUSPENDED/.test(name)) return "abandoned";
  if (/FULL_TIME|FINAL|END_OF/.test(name)) return "finished";
  if (/SCHEDULED/.test(name)) return "scheduled";
  return "live";
}

const ymd = (d: Date) => d.toISOString().slice(0, 10).replace(/-/g, "");
const num = (v: unknown) => (v === undefined || v === null || v === "" ? null : Number(v));
const EXTRA_TIME = /AET|PEN|EXTRA|SHOOTOUT/;
/** Scoreboards give a score as text; team schedules give an object with a value. */
const scoreOf = (c: any) => Number(typeof c.score === "object" && c.score !== null ? c.score.value : c.score);
/** Key event type, from the live API's nested { text } shape. */
const eventText = (k: any) => String(k.type?.text ?? "");

/** A match that finished over two days ago won't change; anything else may, so settlement re-reads it. */
function keepSummary(s: any): number {
  const c = s?.header?.competitions?.[0];
  const over = status(c?.status?.type?.name ?? "") === "finished";
  return over && Date.now() - Date.parse(c.date) > 2 * DAY_MS ? 7 * DAY_MS : 60_000;
}

export class EspnProvider implements FootballProvider {
  readonly id = "espn";
  constructor(private fetchJson: FetchJson, readonly leagues: string[] = ["eng.1", "esp.1", "ita.1", "ger.1", "fra.1", "uefa.champions"]) {}

  private toFixture(league: string, ev: any): Fixture {
    const comp = ev.competitions?.[0] ?? ev;
    const side = (h: string) => comp.competitors.find((c: any) => c.homeAway === h);
    const home = side("home");
    const away = side("away");
    const kickoffUtc = new Date(ev.date ?? comp.date);
    const statusName = comp.status?.type?.name ?? ev.status?.type?.name ?? "";
    const st = status(statusName);
    const wentToExtraTime = EXTRA_TIME.test(statusName);
    const hk = teamKey(home.team.displayName);
    const ak = teamKey(away.team.displayName);
    return {
      key: `${hk}|${ak}|${kickoffUtc.toISOString().slice(0, 10)}`,
      league,
      providerIds: { espn: `${league}:${ev.id}` },
      home: { key: hk, name: home.team.displayName },
      away: { key: ak, name: away.team.displayName },
      kickoffUtc,
      status: st,
      // The listed score includes extra time; only getFixture can rebuild the 90-minute score.
      score90: st === "finished" && !wentToExtraTime ? { home: scoreOf(home), away: scoreOf(away) } : undefined,
      ...(wentToExtraTime ? { wentToExtraTime } : {}),
    };
  }

  async getFixtures(fromUtc: Date, toUtc: Date): Promise<Fixture[]> {
    const out: Fixture[] = [];
    for (let d = new Date(Date.UTC(fromUtc.getUTCFullYear(), fromUtc.getUTCMonth(), fromUtc.getUTCDate())); d <= toUtc; d = new Date(d.getTime() + DAY_MS)) {
      for (const league of this.leagues) {
        // Matches around today change minute to minute; other days rarely do. A moved kickoff is
        // caught by the fixture watch, which reads the match itself.
        const quiet = d.getTime() > Date.now() + DAY_MS || d.getTime() < Date.now() - 3 * DAY_MS;
        const sb = await this.fetchJson(`${BASE}/${league}/scoreboard?dates=${ymd(d)}`, { ttlMs: quiet ? 3 * 3_600_000 : 60_000, staleOk: true });
        for (const ev of sb?.events ?? []) {
          const f = this.toFixture(league, ev);
          if (f.kickoffUtc >= fromUtc && f.kickoffUtc <= toUtc) out.push(f);
        }
      }
    }
    return out;
  }

  /** The bookmaker line ESPN lists for a match (highest-priority provider with all three prices). */
  async matchLine(providerId: string): Promise<MatchLine | undefined> {
    const got = await this.summary(providerId);
    const picks = [...(got?.s.pickcenter ?? [])].sort((a: any, b: any) => (a.provider?.priority ?? 99) - (b.provider?.priority ?? 99));
    for (const p of picks) {
      const line = lineFromPickcenter(p);
      if (line) return line;
    }
    return undefined;
  }

  /**
   * A team's finished matches before `before`, newest first, in every competition ESPN lists
   * (league, cups, Europe). `providerId` is an upcoming match of theirs: it carries ESPN's team id.
   */
  async recentResults(providerId: string, teamKeyWanted: string, before: Date, limit: number): Promise<Fixture[]> {
    const got = await this.summary(providerId);
    const side = got?.s.header?.competitions?.[0]?.competitors?.find((c: any) => teamKey(c.team.displayName) === teamKeyWanted);
    if (!side) return [];
    const sched = await this.fetchJson(`${BASE}/all/teams/${side.team.id}/schedule`, { ttlMs: 3_600_000, staleOk: true });
    return (sched?.events ?? [])
      .filter((e: any) => e.competitions?.[0]?.status?.type?.completed && new Date(e.date) < before)
      .map((e: any) => this.toFixture(e.league?.slug ?? got!.league, e))
      .filter((f: Fixture) => f.status === "finished")
      .sort((a: Fixture, b: Fixture) => b.kickoffUtc.getTime() - a.kickoffUtc.getTime())
      .slice(0, limit);
  }

  private async summary(providerId: string) {
    const [league, id] = providerId.split(":");
    const s = await this.fetchJson(`${BASE}/${league}/summary?event=${id}`, { ttlMs: keepSummary });
    return s ? { league, id, s } : undefined;
  }

  async getFixture(providerId: string): Promise<Fixture | null> {
    const got = await this.summary(providerId);
    if (!got) return null;
    const comp = got.s.header.competitions[0];
    const f = this.toFixture(got.league, { id: got.id, date: comp.date, competitions: [comp] });
    // Extra time and shootouts never count: rebuild the 90-minute score from regulation goals.
    if (f.status === "finished" && f.wentToExtraTime) {
      const regulation = this.events(got.s, f).filter((e) => e.period <= 2 && e.type !== "yellow" && e.type !== "red");
      f.score90 = { home: regulation.filter((e) => e.teamKey === f.home.key).length, away: regulation.filter((e) => e.teamKey === f.away.key).length };
    }
    return f;
  }

  private events(s: any, f: Fixture): (MatchEvent & { period: number })[] {
    const out: (MatchEvent & { period: number })[] = [];
    for (const k of s.keyEvents ?? []) {
      const t = eventText(k);
      let type: MatchEvent["type"] | undefined;
      if (/^Own Goal/.test(t)) type = "own_goal";
      else if (/^Penalty - Scored/.test(t)) type = "penalty_goal";
      else if (/^Goal/.test(t)) type = "goal";
      else if (/^Yellow Card/.test(t)) type = "yellow";
      else if (/^Red Card/.test(t)) type = "red";
      if (!type || !k.team) continue;
      // "45'+2'" is minute 45: stoppage time counts at the half's last minute.
      const minute = Number(String(k.clock?.displayValue ?? "0").split("'")[0]) || 0;
      // ESPN credits an own goal to the team that benefits; keep that, the scoreline depends on it.
      out.push({ minute, period: Number(k.period?.number ?? 1), type, teamKey: teamKey(k.team.displayName), playerName: k.participants?.[0]?.athlete?.displayName });
    }
    return out;
  }

  async getPlayerStats(providerId: string): Promise<PlayerStat[] | null> {
    const got = await this.summary(providerId);
    if (!got) return null;
    const pens = new Map<string, number>();
    for (const k of got.s.keyEvents ?? []) {
      if (/^Penalty - Scored/.test(eventText(k))) {
        const n = k.participants?.[0]?.athlete?.displayName;
        if (n) pens.set(n, (pens.get(n) ?? 0) + 1);
      }
    }
    const out: PlayerStat[] = [];
    for (const r of got.s.rosters ?? []) {
      const tk = teamKey(r.team.displayName);
      for (const p of r.roster ?? []) {
        const st = Object.fromEntries((p.stats ?? []).map((x: any) => [x.name, x.value]));
        const name = p.athlete.displayName as string;
        out.push({
          playerKey: `${tk}:${slug(name)}`,
          name,
          teamKey: tk,
          started: !!p.starter,
          played: !!p.starter || !!p.subbedIn,
          minutes: null,
          goals: Number(st.totalGoals ?? 0),
          penaltyGoals: pens.get(name) ?? 0,
          ownGoals: Number(st.ownGoals ?? 0),
          assists: num(st.goalAssists),
          yellow: Number(st.yellowCards ?? 0),
          red: Number(st.redCards ?? 0),
          shots: num(st.totalShots),
          shotsOnTarget: num(st.shotsOnTarget),
          foulsCommitted: num(st.foulsCommitted),
          foulsWon: num(st.foulsSuffered),
          offsides: num(st.offsides),
          saves: num(st.saves),
        });
      }
    }
    return out;
  }

  async getMatchStats(providerId: string): Promise<MatchStats | null> {
    const got = await this.summary(providerId);
    if (!got) return null;
    const f = (await this.getFixture(providerId))!;
    const teams: TeamStat[] = (got.s.boxscore?.teams ?? []).map((t: any) => {
      const st = Object.fromEntries(t.statistics.map((x: any) => [x.name, x.displayValue]));
      const tk = teamKey(t.team.displayName);
      return {
        teamKey: tk,
        goals: tk === f.home.key ? f.score90?.home ?? 0 : f.score90?.away ?? 0,
        corners: num(st.wonCorners),
        shots: num(st.totalShots),
        shotsOnTarget: num(st.shotsOnTarget),
        fouls: num(st.foulsCommitted),
        offsides: num(st.offsides),
        yellow: num(st.yellowCards),
        red: num(st.redCards),
        saves: num(st.saves),
        possessionPct: num(st.possessionPct),
        tackles: num(st.totalTackles),
        passes: num(st.totalPasses),
      };
    });
    const players = (await this.getPlayerStats(providerId)) ?? [];
    return { players, teams, events: this.events(got.s, f) };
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

export { normalize };
