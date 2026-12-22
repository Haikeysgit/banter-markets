// A claim as BanterAI understood it from chat, before any name is checked against real data.
// The LLM and the rule-based parser both produce this; draft.ts turns it into a market.
import { z } from "zod";

export const PLAYER_STATS = ["goals", "assists", "booked", "yellow", "red", "own_goals", "shots", "shots_on_target", "fouls", "fouls_won", "offsides", "saves", "minutes"] as const;
export const TEAM_STATS = ["goals", "corners", "shots", "shots_on_target", "fouls", "offsides", "yellow", "red", "saves", "possession", "tackles", "passes"] as const;

export const ClaimSchema = z
  .object({
    kind: z.enum(["team_win", "draw", "scoreline", "total_goals", "both_teams_score", "clean_sheet", "team_stat", "half_time", "player_stat", "player_starts", "player_plays", "win_by", "unbeaten", "first_scorer", "goal_before", "season"]),
    /** Names as typed ("Saka", "Man City"); checked later. */
    player: z.string().min(1).max(60).optional(),
    team: z.string().min(1).max(60).optional(),
    opponent: z.string().min(1).max(60).optional(),
    stat: z.enum([...new Set([...PLAYER_STATS, ...TEAM_STATS])] as [string, ...string[]]).optional(),
    op: z.enum(["gte", "eq", "lte"]).optional(),
    n: z.number().int().min(0).max(100).optional(),
    /** Scoreline from `team`'s side: "Arsenal win 2-1" is teamGoals 2, opponentGoals 1. */
    teamGoals: z.number().int().min(0).max(20).optional(),
    opponentGoals: z.number().int().min(0).max(20).optional(),
    /** team_stat over both teams together ("12+ corners in the match"). */
    matchTotal: z.boolean().optional(),
    /** half_time: "team" means `team` leads at the break. */
    result: z.enum(["team", "draw"]).optional(),
    minute: z.number().int().min(1).max(90).optional(),
    /** season: what happens by the end of the season; "above" needs `opponent`. */
    outcome: z.enum(["champion", "top4", "relegated", "above"]).optional(),
    /** season: the competition as typed ("Premier League", "Champions League", "the league"). */
    competition: z.string().min(1).max(40).optional(),
    /** "today", "tomorrow", "weekend", a weekday ("saturday") or a date (YYYY-MM-DD), in the user's time zone. */
    when: z.string().max(20).optional(),
  })
  .strict();

export type ParsedClaim = z.infer<typeof ClaimSchema>;

/** What a parser makes of a message. null: not a football claim at all. */
export type ParseResult = { claim: ParsedClaim } | { clarify: string } | { refuse: string } | null;

export type ParseCtx = { userTz: string; nowUtc: Date };
