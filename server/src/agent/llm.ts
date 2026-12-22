// Free-tier LLMs for reading claims (spec D18): Groq first, then Gemini. Answers are validated
// before use; anything malformed is ignored. A provider that hits its rate limit is skipped for as
// long as it asks (Retry-After), and when none is left the caller uses the rule-based parser.
import { z } from "zod";

import { ClaimSchema, type ParseCtx, type ParseResult, type ParsedClaim } from "./claim.js";

export type LlmProviderConfig = { name: "groq" | "gemini"; apiKey: string; model: string };

const Answer = z.discriminatedUnion("type", [
  z.object({ type: z.literal("claim"), claim: ClaimSchema, edit: z.boolean().optional(), lost: z.string().max(200).optional() }),
  z.object({ type: z.literal("clarify"), message: z.string().min(1).max(300) }),
  z.object({ type: z.literal("refuse"), message: z.string().min(1).max(300) }),
  z.object({ type: z.literal("none") }),
]);

export const SYSTEM_PROMPT = `You are BanterAI, the market maker in a football group chat used mostly by Nigerian friends.
Read ONE chat message and reply with JSON only.

If the message is a claim that football match data can settle, reply
{"type":"claim","claim":{...},"edit":false}
Claim fields (leave out anything not said):
- kind: one of team_win, draw, scoreline, total_goals, both_teams_score, clean_sheet, team_stat, half_time, player_stat, player_starts, player_plays, win_by, unbeaten, first_scorer, goal_before, season
- player: player name as written ("Saka")
- team: the team the claim is about ("Man City"); for player claims, the player's team only if the message says it
- opponent: the other team, if named
- stat: for player_stat one of goals, assists, booked, yellow, red, own_goals, shots, shots_on_target, fouls, fouls_won, offsides, saves, minutes; for team_stat one of goals, corners, shots, shots_on_target, fouls, offsides, yellow, red, saves, possession, tackles, passes
- op: "gte" (at least), "eq" (exactly) or "lte" (at most); n: whole number
- teamGoals, opponentGoals: for scoreline, goals of team and opponent ("Arsenal win 2-1" is 2 and 1)
- matchTotal: true when a team_stat counts both teams together ("10+ corners in the match")
- result: for half_time, "team" (team leads at the break) or "draw"
- minute: for goal_before, the minute ("goal before 10 minutes" is 10)
- when: "today", "tomorrow", "weekend", a weekday like "saturday", or YYYY-MM-DD; leave out if not said
- outcome: for season, one of "champion" (wins the league or the Champions League), "top4", "relegated", "above" (finishes above opponent)
- competition: for season, the competition as written ("Premier League", "La Liga", "Champions League", "the league")
Rules: a number with no "exactly" means at least that many ("Saka scores 2", "5 saves" are op gte);
"over N goals" means more than N ("over 2.5" is gte 3, "over 3" is gte 4); "under N" means fewer than N ("under 2.5" is lte 2, "under 3" is lte 2);
"brace" is goals gte 2, "hat-trick" is goals gte 3;
"X scores" or "X scores against Y" is player_stat goals gte 1; first_scorer is only for "scores first", "opens the scoring", "first goal";
"beat", "smash", "thrash", "destroy", "win" are team_win; "goalless" is total_goals eq 0;
a keeper "keeps a clean sheet" is clean_sheet with player set to the keeper;
"to score" alone is goals gte 1; "booked"/"carded"/"collect yellow" is stat booked gte 1; "keep a clean sheet" is clean_sheet;
"benched", "dropped", "on the bench", "won't start" are player_starts (in the starting eleven);
"plays", "features", "comes on", "gets minutes", "misses the game", "is out" are player_plays (starts OR comes on): playing and starting are different claims;
"win by 3", "win by two goals or more" are win_by with n; "Arsenal score 3" (the team) is team_stat goals gte 3;
"won't lose", "at least a draw", "avoid defeat" are unbeaten with that team;
"both teams to score"/"BTTS"/"GG" is both_teams_score; "win" with no opponent is team_win without opponent;
season is for the whole season, never one match: "Arsenal will win the league", "PSG win the Champions League", "Chelsea finish top four", "United go down", "Arsenal finish above Spurs";
winning a competition or a title is always season, not team_win;
Pidgin: "go" means will ("Saka go score"), "dey" can mean is, "no go" means will not.
A claim that something will NOT happen ("Saka no go score") is the same market: give the positive claim.

Keep the exact meaning. If the fields can't say everything the message says (a header, from outside the box, two things
together, a time window), give the closest claim and add "lost": a few plain words for what is left out, like
"whether it's a header". Leave "lost" out when nothing is lost. A NOT is never lost.

If the message edits the current claim given below ("make it 2+", "Chelsea, not Arsenal", "second half"),
reply with the whole updated claim and "edit":true.
If it is a football claim but the match or player is unclear, reply {"type":"clarify","message":"<one short question>"}.
If it is an opinion or something match data can't settle ("Saka is the best", "Arsenal are the biggest club"), reply
{"type":"refuse","message":"<one short playful line suggesting a claim the data can settle>"}.
Otherwise (chat, questions, jokes) reply {"type":"none"}.`;

const Judgement = z.object({ meaning: z.enum(["same", "opposite", "different"]), missing: z.string().max(200).optional() });

export const JUDGE_PROMPT = `A friend made a football claim ("said"). A market was made from it ("question", with its "rule").
Decide if the market settles exactly the friend's claim. Reply with JSON only: {"meaning":"...","missing":"..."}.
- "same": whenever the friend turns out right the market is YES, and whenever they're wrong it is NO.
- "opposite": whenever the friend is right the market is NO ("Saka won't score" with "Will Saka score?").
- "different": some result would make the friend right but the market wrong for them, or the other way round.
Try to imagine such a result before you answer. Playing and starting differ (a substitute plays without starting).
"Won't win" allows a draw, so it is the opposite of "Will they win?". "Won't lose" is the opposite of "Will the other team win?".
If "earlier" is given, that question was already open: "said" either changes it ("make it 2+", "not Saka, Palmer"), so the
friend's claim is the earlier one with that change, or is a whole new claim of its own that replaces it.
"facts" were looked up in live data today and beat your memory: players change clubs, so never doubt who a player is, who
they play for or which match it is. Judge only WHAT is claimed to happen.
The match is already confirmed as the one the friend means: "next game" IS the match in the rule. A question that names the
opponent or the date when the friend didn't is never "different" for that reason.
Ignore: 90 minutes against extra time,
void rules, spelling, nicknames, opinions about how likely it is, and pidgin wording. A bare number means at least that many.
"missing": only for "different", a few plain words for what the market leaves out or changes, like "whether it's a header".`;

/** Keep only set fields: LLMs often send nulls for fields they don't use. */
function dropEmpty(v: unknown): unknown {
  if (!v || typeof v !== "object" || Array.isArray(v)) return v;
  return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null && x !== undefined && x !== "").map(([k, x]) => [k, dropEmpty(x)]));
}

/** Words and dates that name a day. Without one, the claim means "the next match". */
const SAYS_A_DAY = /\b(today|tonight|tomorrow|tmrw|weekend|monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun|boxing day|christmas|new year|next week|this week|\d{1,2}(st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)|\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2})\b/i;

/**
 * How long to leave a provider alone after a 429: what its Retry-After header says (seconds or an
 * HTTP date), else a minute. Free tiers limit requests per minute, so a short pause is enough;
 * a daily quota answers with a long Retry-After.
 */
function retryAfter(res: Response, now: Date): Date {
  const h = res.headers.get("retry-after");
  const secs = h && /^\d+(\.\d+)?$/.test(h.trim()) ? Number(h) : NaN;
  if (Number.isFinite(secs)) return new Date(now.getTime() + Math.max(1, secs) * 1000);
  const at = h ? Date.parse(h) : NaN;
  if (Number.isFinite(at) && at > now.getTime()) return new Date(at);
  return new Date(now.getTime() + 60_000);
}

export class LlmChain {
  private pausedUntil = new Map<string, Date>();

  constructor(
    private providers: LlmProviderConfig[],
    private fetchFn: typeof fetch = fetch,
    private now: () => Date = () => new Date(),
  ) {}

  /** "provider:model" for each model, in the order they are tried. */
  models(): string[] {
    return this.providers.map((p) => `${p.name}:${p.model}`);
  }

  /** Whether any provider can be asked right now. */
  available(): boolean {
    return this.providers.some((p) => this.ready(p));
  }

  /** Limits are per model (Groq: 100 a day, 10 a minute each), so pauses are too. */
  private ready(p: LlmProviderConfig) {
    const until = this.pausedUntil.get(`${p.name}:${p.model}`);
    return !until || this.now() >= until;
  }

  /** The answer, or undefined when no provider could give a valid one. */
  async parse(text: string, ctx: ParseCtx, current?: ParsedClaim): Promise<(ParseResult & {}) | null | undefined> {
    const local = new Intl.DateTimeFormat("en-GB", { timeZone: ctx.userTz, weekday: "long", year: "numeric", month: "2-digit", day: "2-digit" }).format(ctx.nowUtc);
    const user = JSON.stringify({ message: text, today: local, ...(current ? { currentClaim: current } : {}) });
    for (const p of this.providers) {
      if (!this.ready(p)) continue;
      let raw: string | undefined;
      try {
        raw = await this.ask(p, SYSTEM_PROMPT, user);
      } catch {
        continue; // network trouble: try the next provider
      }
      if (raw === undefined) continue;
      let json: unknown;
      try {
        json = dropEmpty(JSON.parse(raw));
      } catch {
        continue;
      }
      // Some models tuck these two inside the claim.
      const inner = (json as { claim?: Record<string, unknown> })?.claim;
      for (const k of ["lost", "edit"]) {
        if (inner && k in inner) {
          (json as Record<string, unknown>)[k] ??= inner[k];
          delete inner[k];
        }
      }
      const a = Answer.safeParse(json);
      if (!a.success) continue;
      const ans = a.data;
      if (ans.type === "claim") {
        // A day is only kept if the message names one; models like to fill in "today" on their own.
        const claim = { ...ans.claim };
        if (claim.when && !SAYS_A_DAY.test(text)) delete claim.when;
        // And the reverse: "this weekend" isn't simply the next match, which may be midweek.
        else if (claim.kind !== "season" && /\bweekend\b/i.test(text) && !/\b(?:sat|sun)/i.test(text)) claim.when = "weekend";
        return { claim, ...(ans.edit ? { edit: true } : {}), ...(ans.lost ? { lost: ans.lost } : {}) } as ParseResult;
      }
      if (ans.type === "clarify") return { clarify: ans.message };
      if (ans.type === "refuse") return { refuse: ans.message };
      return null;
    }
    return undefined;
  }

  /**
   * Does the finished market question mean what the friend said? A second opinion on every new
   * claim, asked of a different model first, so a claim no market fits is caught whatever it is.
   * Undefined when no model could answer.
   */
  async judge(said: string, question: string, rule: string, earlier?: string, facts: string[] = []): Promise<{ meaning: "same" | "opposite" | "different"; missing?: string } | undefined> {
    for (const p of [...this.providers.slice(1), ...this.providers.slice(0, 1)]) {
      if (!this.ready(p)) continue;
      try {
        const raw = await this.ask(p, JUDGE_PROMPT, JSON.stringify({ said, ...(earlier ? { earlier } : {}), question, rule, ...(facts.length ? { facts } : {}) }), 8_000);
        const a = raw === undefined ? undefined : Judgement.safeParse(dropEmpty(JSON.parse(raw)));
        if (a?.success) return a.data;
      } catch {
        continue;
      }
    }
    return undefined;
  }

  /** The model's text, or undefined after a refusal by the API (quota pauses the provider). */
  private async ask(p: LlmProviderConfig, system: string, user: string, timeoutMs = 15_000): Promise<string | undefined> {
    const signal = AbortSignal.timeout(timeoutMs);
    const res =
      p.name === "groq"
        ? await this.fetchFn("https://api.groq.com/openai/v1/chat/completions", {
            method: "POST",
            signal,
            headers: { authorization: `Bearer ${p.apiKey}`, "content-type": "application/json" },
            body: JSON.stringify({
              model: p.model,
              temperature: 0,
              response_format: { type: "json_object" },
              messages: [
                { role: "system", content: system },
                { role: "user", content: user },
              ],
            }),
          })
        : await this.fetchFn(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(p.model)}:generateContent`, {
            method: "POST",
            signal,
            headers: { "x-goog-api-key": p.apiKey, "content-type": "application/json" },
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: system }] },
              contents: [{ role: "user", parts: [{ text: user }] }],
              generationConfig: { temperature: 0, responseMimeType: "application/json" },
            }),
          });
    if (res.status === 429) {
      this.pausedUntil.set(`${p.name}:${p.model}`, retryAfter(res, this.now()));
      return undefined;
    }
    if (!res.ok) return undefined;
    const body = await res.json();
    return p.name === "groq" ? body?.choices?.[0]?.message?.content : body?.candidates?.[0]?.content?.parts?.[0]?.text;
  }
}

/**
 * Free models tried in order (checked 2026-12-21). Each has its own allowance, so when one runs
 * out the next takes over. Override with a comma-separated AGENT_MODEL_GROQ / AGENT_MODEL_GEMINI.
 */
export const DEFAULT_MODELS = { groq: "openai/gpt-oss-120b,openai/gpt-oss-20b,qwen/qwen3.8-27b", gemini: "gemini-3.5-flash-lite" } as const;

/** One provider's models from the environment, empty without a key. */
export function providerFromEnv(name: "groq" | "gemini", env: Record<string, string | undefined>): LlmProviderConfig[] {
  const apiKey = name === "groq" ? env.GROQ_API_KEY : env.GEMINI_API_KEY;
  const models = ((name === "groq" ? env.AGENT_MODEL_GROQ : env.AGENT_MODEL_GEMINI) || DEFAULT_MODELS[name]).split(",").map((m) => m.trim()).filter(Boolean);
  return apiKey ? models.map((model) => ({ name, apiKey, model })) : [];
}

/** Providers from the environment, in AGENT_PROVIDERS order; those without a key are left out. */
export function llmFromEnv(env: Record<string, string | undefined>, fetchFn: typeof fetch = fetch): LlmChain {
  const order = (env.AGENT_PROVIDERS ?? "groq,gemini").split(",").map((s) => s.trim());
  return new LlmChain(order.flatMap((n) => (n === "groq" || n === "gemini" ? providerFromEnv(n, env) : [])), fetchFn);
}
