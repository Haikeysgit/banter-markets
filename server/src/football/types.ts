// Football data as the app sees it, whichever provider it came from. A null stat means the provider
// doesn't carry it, so markets on that stat settle from a single source (spec D16).

export type FixtureStatus = "scheduled" | "live" | "finished" | "postponed" | "abandoned";

export type Team = { key: string; name: string };

export type Fixture = {
  /** Canonical "homeKey|awayKey|YYYY-MM-DD" (UTC kickoff date): the same match from any provider. */
  key: string;
  league: string;
  providerIds: Record<string, string>;
  home: Team;
  away: Team;
  kickoffUtc: Date;
  status: FixtureStatus;
  /** Score after 90 minutes plus stoppage; extra time and shootouts never count. */
  score90?: { home: number; away: number };
  /** Set when the match went to extra time or penalties: stats that can't be split by period can't settle. */
  wentToExtraTime?: boolean;
};

export type PlayerStat = {
  playerKey: string;
  name: string;
  /** The name the source shows on screen when it differs from the full name (FPL "web_name"). */
  shortName?: string;
  teamKey: string;
  started: boolean | null;
  played: boolean;
  minutes: number | null;
  goals: number;
  penaltyGoals: number | null;
  ownGoals: number;
  assists: number | null;
  yellow: number;
  red: number;
  shots: number | null;
  shotsOnTarget: number | null;
  foulsCommitted: number | null;
  foulsWon: number | null;
  offsides: number | null;
  saves: number | null;
};

export type TeamStat = {
  teamKey: string;
  goals: number;
  corners: number | null;
  shots: number | null;
  shotsOnTarget: number | null;
  fouls: number | null;
  offsides: number | null;
  yellow: number | null;
  red: number | null;
  saves: number | null;
  possessionPct: number | null;
  tackles: number | null;
  passes: number | null;
};

export type MatchEvent = {
  minute: number;
  /** 1 and 2 are the halves, 3 and 4 extra time, 5 the shootout. Absent when the source doesn't say. */
  period?: number;
  type: "goal" | "penalty_goal" | "own_goal" | "yellow" | "red";
  teamKey: string;
  playerName?: string;
};

export type MatchStats = { players: PlayerStat[]; teams: TeamStat[]; events: MatchEvent[] | null };

export type Lineup = { starters: string[]; subsUsed: string[]; unused: string[] };

export interface FootballProvider {
  readonly id: string;
  readonly leagues: string[];
  getFixtures(fromUtc: Date, toUtc: Date): Promise<Fixture[]>;
  getFixture(providerId: string): Promise<Fixture | null>;
  getLineups(providerId: string): Promise<Lineup | null>;
  getPlayerStats(providerId: string): Promise<PlayerStat[] | null>;
  getMatchStats(providerId: string): Promise<MatchStats | null>;
}

/** Fetch JSON by URL; undefined when there is no data (for example a day with no recording). */
export type FetchJson = (
  url: string,
  opts?: {
    ttlMs?: number | ((data: any) => number);
    /** While the source is refusing us or down, an answer up to a day old will do. Never for settling. */
    staleOk?: boolean;
  },
) => Promise<any | undefined>;
