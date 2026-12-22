// Turns what people type ("Barca", "Saka", "Ödegaard") into teams and players the data knows.
// Ambiguous names return every equally good match, so the agent can ask which one.
import { findTeams, normalize, slug, type TeamCandidate } from "./names.js";
import type { FplProvider } from "./fpl.js";
import type { FootballProvider } from "./types.js";

export type PlayerCandidate = {
  playerKey: string;
  name: string;
  teamKey: string;
  aliases: string[];
  /** How well known: the share of fantasy managers who pick them, in %. Premier League only. */
  popularity?: number;
};

export class EntityIndex {
  constructor(private players: PlayerCandidate[]) {}

  resolveTeam(name: string): TeamCandidate[] {
    return findTeams(name);
  }

  /** Best matches for a player name. `aroundUtc` is the match date the directory was built for. */
  resolvePlayer(name: string, _aroundUtc: Date): PlayerCandidate[] {
    const q = normalize(name);
    if (!q) return [];
    const scored = this.players
      .map((p) => {
        const full = normalize(p.name);
        const parts = full.split(" ");
        let score = 0;
        if (full === q) score = 1;
        else if (p.aliases.includes(q) || parts[parts.length - 1] === q) score = 0.9;
        else if (parts.includes(q)) score = 0.7;
        else if (q.length >= 4 && full.includes(q)) score = 0.5;
        return { p, score };
      })
      .filter((x) => x.score > 0);
    const top = Math.max(0, ...scored.map((x) => x.score));
    const seen = new Set<string>();
    return scored
      .filter((x) => x.score === top)
      .map((x) => x.p)
      .filter((p) => (seen.has(p.playerKey) ? false : (seen.add(p.playerKey), true)));
  }
}

/**
 * Every player the data knows around a date: all Premier League squads from FPL (one request, with
 * FPL's short names as aliases), plus anyone in ESPN line-ups within a week either side for the
 * other leagues.
 */
export async function buildPlayerDirectory(fpl: FootballProvider & { squads?: FplProvider["squads"] }, espn: FootballProvider, around: Date): Promise<PlayerCandidate[]> {
  const out = new Map<string, PlayerCandidate>();
  const add = (p: { playerKey: string; name: string; teamKey: string; popularity?: number }, extra: string[] = []) => {
    const cur = out.get(p.playerKey);
    if (cur) cur.aliases.push(...extra.map(normalize));
    else out.set(p.playerKey, { playerKey: p.playerKey, name: p.name, teamKey: p.teamKey, aliases: extra.map(normalize), popularity: p.popularity });
  };
  if (fpl.squads) for (const p of await fpl.squads()) add(p, p.shortName ? [p.shortName] : []);
  const week = 7 * 86_400_000;
  const from = new Date(around.getTime() - week);
  const to = new Date(around.getTime() + week);
  for (const f of await espn.getFixtures(from, to)) {
    // The Premier League already came from FPL's squads.
    if (fpl.squads && f.league === "eng.1") continue;
    if (f.status !== "finished" && f.status !== "live") continue;
    for (const p of (await espn.getPlayerStats(f.providerIds.espn)) ?? []) add(p);
  }
  return [...out.values()];
}

export { slug };
