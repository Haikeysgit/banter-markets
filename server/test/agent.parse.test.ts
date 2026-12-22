import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { draftMarket, type DraftOutcome } from "../src/agent/draft.js";
import { fallbackParse } from "../src/agent/fallback.js";
import { LlmChain, llmFromEnv } from "../src/agent/llm.js";
import { openingOdds } from "../src/agent/odds.js";
import { parseClaim } from "../src/agent/parse.js";
import type { ParsedClaim } from "../src/agent/claim.js";
import type { MarketSpec, MatchSubject as MarketSubject } from "../src/resolver/rules.js";
import type { Fixture } from "../src/football/types.js";
import { NOW, TZ, draftDeps } from "./agentFixtures.js";
import { replayingFetch } from "./llmReplay.js";
import { matchesExpectation as matches } from "./phrasingMatch.js";

const ctx = { userTz: TZ, nowUtc: NOW, circleId: null, creatorId: null };
const claimOf = (text: string) => {
  const r = fallbackParse(text);
  if (!r || !("claim" in r)) throw new Error(`no claim from "${text}": ${JSON.stringify(r)}`);
  return r.claim;
};
const drafted = (o: DraftOutcome) => {
  if (!("draft" in o)) throw new Error(`expected a draft, got ${JSON.stringify(o)}`);
  return { ...o.draft, subject: o.draft.subject as MarketSubject };
};

describe("a match named only to say which one", () => {
  // The claim is about the goals, not the team, so a model may leave the team out.
  const reading = (claim: ParsedClaim) => ({ available: () => true, parse: async () => ({ claim }) }) as unknown as LlmChain;
  const goals: ParsedClaim = { kind: "total_goals", op: "gte", n: 3 };
  const parse = (text: string, claim = goals) => parseClaim(text, { userTz: TZ, nowUtc: NOW }, reading(claim));

  it("is_picked_up_from_the_message", async () => {
    expect(await parse("over 2.5 goals in the Arsenal game")).toEqual({ claim: { ...goals, team: "Arsenal" } });
    expect(await parse("I'm telling you, over 2.5 goals in Real Madrid's next match!")).toEqual({ claim: { ...goals, team: "Real Madrid" } });
    expect(await parse("both teams to score in Chelsea vs Spurs", { kind: "both_teams_score" })).toEqual({ claim: { kind: "both_teams_score", team: "Chelsea", opponent: "Spurs" } });
  });

  it("is_never_invented_or_overruled", async () => {
    for (const t of ["over 2.5 goals in this game", "over 2.5 goals in the next match", "over 2.5 goals in their game"]) expect(await parse(t), t).toEqual({ claim: goals });
    const own: ParsedClaim = { ...goals, team: "Leeds" };
    expect(await parse("Leeds over 2.5 goals in the Arsenal game", own)).toEqual({ claim: own });
    const saka: ParsedClaim = { kind: "player_stat", player: "Saka", stat: "goals", op: "gte", n: 1 };
    expect(await parse("Saka scores in the Arsenal game", saka)).toEqual({ claim: saka });
  });
});

describe("rule-based fallback (spec: 6 patterns x 3)", () => {
  const cases: [string, Partial<ParsedClaim>][] = [
    // <player> will score
    ["Saka will score", { kind: "player_stat", player: "Saka", stat: "goals", op: "gte", n: 1 }],
    ["Osimhen to score today", { kind: "player_stat", player: "Osimhen", stat: "goals", op: "gte", n: 1, when: "today" }],
    ["Haaland go score tonight", { kind: "player_stat", player: "Haaland", stat: "goals", op: "gte", n: 1, when: "today" }],
    // <player> scores <n>+
    ["Haaland scores 2+", { kind: "player_stat", player: "Haaland", stat: "goals", op: "gte", n: 2 }],
    ["Saka to score 2 or more", { kind: "player_stat", player: "Saka", stat: "goals", op: "gte", n: 2 }],
    ["Palmer will score a hat-trick", { kind: "player_stat", player: "Palmer", stat: "goals", op: "gte", n: 3 }],
    // <team> (will) beat/win (against) <team>
    ["Arsenal will beat Chelsea", { kind: "team_win", team: "Arsenal", opponent: "Chelsea" }],
    ["Man City to win against Liverpool", { kind: "team_win", team: "Man City", opponent: "Liverpool" }],
    ["Barca go beat Real Madrid tomorrow", { kind: "team_win", team: "Barca", opponent: "Real Madrid", when: "tomorrow" }],
    // <team> vs <team> over/under <n> goals
    ["Arsenal vs Chelsea over 2.5 goals", { kind: "total_goals", team: "Arsenal", opponent: "Chelsea", op: "gte", n: 3 }],
    ["over 2.5 goals in the Arsenal game", { kind: "total_goals", team: "Arsenal", op: "gte", n: 3 }],
    ["Under 3 goals in Man City's next match", { kind: "total_goals", team: "Man City", op: "lte", n: 2 }],
    ["over 2.5 goals in Liverpool v Leeds", { kind: "total_goals", team: "Liverpool", opponent: "Leeds", op: "gte", n: 3 }],
    ["Liverpool v Leeds under 1.5 goals", { kind: "total_goals", team: "Liverpool", opponent: "Leeds", op: "lte", n: 1 }],
    ["City vs Spurs over 3 goals", { kind: "total_goals", team: "City", opponent: "Spurs", op: "gte", n: 4 }],
    // <player> gets booked/carded
    ["Casemiro gets booked", { kind: "player_stat", player: "Casemiro", stat: "booked", op: "gte", n: 1 }],
    ["Rice will get carded", { kind: "player_stat", player: "Rice", stat: "booked", op: "gte", n: 1 }],
    ["Caicedo go collect yellow", { kind: "player_stat", player: "Caicedo", stat: "booked", op: "gte", n: 1 }],
    // <player> starts
    ["Rashford starts", { kind: "player_starts", player: "Rashford" }],
    ["Mainoo will start", { kind: "player_starts", player: "Mainoo" }],
    ["Saka to start tomorrow", { kind: "player_starts", player: "Saka", when: "tomorrow" }],
  ];
  it("fallback_handles_all_six_patterns", () => {
    for (const [text, want] of cases) expect(claimOf(text), text).toEqual(want);
  });

  it("not_a_claim_is_null", () => {
    expect(fallbackParse("who's watching tonight?")).toBeNull();
    expect(fallbackParse("lol")).toBeNull();
  });

  it("refuses_opinion_claims", () => {
    for (const t of ["Saka is the best player", "Messi is the GOAT", "Palmer is better than Saka", "Rashford is overrated"]) {
      const r = fallbackParse(t);
      expect(r && "refuse" in r, t).toBe(true);
    }
  });
});

describe("drafting a market", () => {
  it("player_claim_becomes_a_full_draft", async () => {
    const d = drafted(await draftMarket(claimOf("Saka scores 2+"), ctx, draftDeps()));
    expect(d.subject.spec).toEqual({ kind: "player_stat", player: { name: "Bukayo Saka", teamKey: "arsenal", aliases: [] }, stat: "goals", op: "gte", n: 2 });
    expect(d.subject.fixture).toMatchObject({ key: "arsenal|everton|2026-12-22", league: "eng.1", providerIds: { espn: "eng.1:9002", fpl: "17:172" } });
    expect(d.closeAt.toISOString()).toBe("2026-12-22T19:30:00.000Z"); // betting closes at kickoff
    expect(d.sourceMode).toBe("dual");
    expect(d.kind).toBe("player_stat");
    expect(d.liquidity).toBe(500_000_000_000n); // 50,000 test USD: deep enough that no one bet swings it
    expect(d.p0Bps).toBe(5000);
    expect(d.question).toMatch(/Bukayo Saka/);
    expect(d.question).toMatch(/2\+ goals/);
    // The rule says exactly how it settles.
    expect(d.ruleText).toMatch(/at least 2 goals/);
    expect(d.ruleText).toMatch(/90 minutes plus stoppage/);
    expect(d.ruleText).toMatch(/Penalties count, own goals don't/);
    expect(d.ruleText).toMatch(/Void if the player doesn't play/);
    expect(d.ruleText).toMatch(/ESPN and Fantasy Premier League/);
    expect(d.ruleText).toMatch(/Arsenal v Everton/);
  });

  it("matchday_market_gets_the_bigger_pot", async () => {
    const d = drafted(await draftMarket(claimOf("Saka will score"), { ...ctx, matchday: true }, draftDeps()));
    expect(d.liquidity).toBe(500_000_000_000n);
  });

  it("team_win_and_total_goals_drafts", async () => {
    const w = drafted(await draftMarket(claimOf("Man City to win against Spurs"), ctx, draftDeps()));
    expect(w.subject.spec).toEqual({ kind: "team_win", teamKey: "manchester-city" });
    expect(w.ruleText).toMatch(/A draw is NO/);
    const t = drafted(await draftMarket(claimOf("Liverpool v Leeds under 1.5 goals"), ctx, draftDeps()));
    expect(t.subject.spec).toEqual({ kind: "total_goals", op: "lte", n: 1 });
    expect(t.subject.fixture.key).toBe("liverpool|leeds-united|2026-12-26");
  });

  it("single_source_league_says_so", async () => {
    const d = drafted(await draftMarket(claimOf("Barca go beat Real Madrid"), ctx, draftDeps()));
    expect(d.sourceMode).toBe("single");
    expect(d.subject.fixture.providerIds).toEqual({ espn: "esp.1:9005" });
    expect(d.ruleText).toMatch(/Settled by ESPN\./);
  });

  it("team_claim_named_by_a_player_uses_the_players_team", async () => {
    // "Raya keeps a clean sheet": the claim is about Arsenal, said through their keeper.
    const claim: ParsedClaim = { kind: "clean_sheet", player: "Saka" };
    const d = drafted(await draftMarket(claim, ctx, draftDeps()));
    expect(d.subject.spec).toEqual({ kind: "clean_sheet", teamKey: "arsenal" });
    expect(d.subject.fixture.key).toBe("arsenal|everton|2026-12-22");
  });

  it("dual_market_needs_the_match_in_both_sources", async () => {
    // FPL hasn't listed Arsenal v Everton: a two-source market would never settle, so no draft.
    const deps = draftDeps();
    const fpl = { ...deps.fpl!, getFixtures: async () => [] };
    const r = await draftMarket(claimOf("Saka will score"), ctx, { ...deps, fpl });
    expect("refuse" in r && r.refuse).toMatch(/second source/);
  });

  it("ambiguous_player_returns_clarify_question", async () => {
    const r = await draftMarket(claimOf("Gabriel will score"), ctx, draftDeps());
    if (!("clarify" in r)) throw new Error(JSON.stringify(r));
    expect(r.clarify).toMatch(/Gabriel Magalhães/);
    expect(r.clarify).toMatch(/Gabriel Martinelli/);
    // "Gabriel Martinelli Silva" is FPL's spelling of Martinelli, not a third player.
    expect(r.pending.options.map((o) => o.label)).toEqual(["Gabriel Magalhães (Arsenal)", "Gabriel Martinelli (Arsenal)"]);
  });

  it("player_spelled_two_ways_keeps_both_names", async () => {
    const d = drafted(await draftMarket(claimOf("Martinelli will score"), ctx, draftDeps()));
    expect(d.subject.spec).toMatchObject({ player: { name: "Gabriel Martinelli", teamKey: "arsenal", aliases: ["Gabriel Martinelli Silva"] } });
  });

  it("today_means_user_local_date", async () => {
    // 23:30 UTC on the 20th is 00:30 on the 21st in Lagos: "today" is the 21st.
    const d = drafted(await draftMarket(claimOf("Chelsea will beat Villa today"), ctx, draftDeps()));
    expect(d.closeAt.toISOString()).toBe("2026-12-21T20:00:00.000Z");
    expect(d.ruleText).toMatch(/Mon 21 Dec, 21:00/); // shown in the user's own time
  });

  it("no_match_on_that_day_is_refused_with_the_reason", async () => {
    const r = await draftMarket(claimOf("Arsenal will beat Everton today"), ctx, draftDeps());
    expect("refuse" in r && r.refuse).toMatch(/Arsenal/);
  });

  it("team_outside_covered_leagues_is_refused", async () => {
    const r = await draftMarket(claimOf("Enyimba will beat Rangers"), ctx, draftDeps());
    expect("refuse" in r && r.refuse).toMatch(/Premier League/);
  });

  it("unknown_player_is_refused_not_guessed", async () => {
    const r = await draftMarket(claimOf("Nobody Atall will score"), ctx, draftDeps());
    expect("refuse" in r).toBe(true);
  });

  it("stat_with_no_source_in_that_league_is_refused", async () => {
    // Minutes come only from FPL, which doesn't cover La Liga.
    const claim: ParsedClaim = { kind: "player_stat", player: "Lamine Yamal", stat: "minutes", op: "gte", n: 60 };
    const r = await draftMarket(claim, ctx, draftDeps());
    expect("refuse" in r && r.refuse).toMatch(/La Liga/);
  });

  it("past_kickoff_is_never_drafted", async () => {
    const r = await draftMarket(claimOf("Chelsea will beat Villa"), { ...ctx, nowUtc: new Date("2026-12-21T20:00:00Z") }, draftDeps());
    expect("draft" in r).toBe(false);
  });
});

describe("opening odds", () => {
  it("p0_clamped_and_defaults_to_5000", () => {
    expect(openingOdds([])).toBe(5000);
    expect(openingOdds(["yes", "yes"])).toBe(5000); // fewer than 3 matches of data
    expect(openingOdds(Array(10).fill("yes"))).toBe(9000);
    expect(openingOdds(Array(10).fill("no"))).toBe(1000);
    expect(openingOdds(["yes", "yes", "yes", "no", "no", "yes", "no", "yes", "no", "yes"])).toBe(6000);
  });

  it("draft_opens_at_the_price_for_this_claim_and_match", async () => {
    const asked: string[] = [];
    const price = async (spec: MarketSpec, f: Fixture) => (asked.push(`${spec.kind} ${f.key}`), 2850);
    const d = drafted(await draftMarket({ kind: "scoreline", team: "Arsenal", opponent: "Everton", teamGoals: 2, opponentGoals: 0 }, ctx, draftDeps({ price })));
    expect(asked).toEqual(["scoreline arsenal|everton|2026-12-22"]);
    expect(d.p0Bps).toBe(2850);
  });

  it("draft_still_opens_when_pricing_fails", async () => {
    const price = async () => {
      throw new Error("ESPN down");
    };
    expect(drafted(await draftMarket(claimOf("Saka will score"), ctx, draftDeps({ price }))).p0Bps).toBe(5000);
  });
});

describe("LLM providers", () => {
  const ok = (content: string) => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
  const gem = (text: string) => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }), { status: 200 });
  const claimJson = JSON.stringify({ type: "claim", claim: { kind: "player_stat", player: "Saka", stat: "goals", op: "gte", n: 1 } });

  it("llm_fails_over_on_quota_from_each_provider", async () => {
    const hits: string[] = [];
    let groqDown = true;
    let geminiDown = false;
    const clock = { now: new Date("2026-12-21T10:20:00Z") };
    const fetchFn = async (url: string | URL | Request) => {
      const u = String(url);
      if (u.includes("groq")) {
        hits.push("groq");
        // A per-minute limit: the API says when to come back.
        return groqDown ? new Response("rate limited", { status: 429, headers: { "retry-after": "20" } }) : ok(claimJson);
      }
      hits.push("gemini");
      // No Retry-After: wait a minute.
      return geminiDown ? new Response("quota", { status: 429 }) : gem(claimJson);
    };
    const chain = new LlmChain(
      [
        { name: "groq", apiKey: "k1", model: "m1" },
        { name: "gemini", apiKey: "k2", model: "m2" },
      ],
      fetchFn as typeof fetch,
      () => clock.now,
    );
    expect(await chain.parse("Saka will score", { userTz: TZ, nowUtc: clock.now })).toEqual({ claim: { kind: "player_stat", player: "Saka", stat: "goals", op: "gte", n: 1 } });
    expect(hits).toEqual(["groq", "gemini"]);
    // Groq is paused for the 20 seconds it asked for: not asked again before then.
    await chain.parse("Saka will score", { userTz: TZ, nowUtc: clock.now });
    expect(hits).toEqual(["groq", "gemini", "gemini"]);
    // Gemini runs out too: no LLM left, the caller falls back to rules.
    geminiDown = true;
    expect(await chain.parse("Saka will score", { userTz: TZ, nowUtc: clock.now })).toBeUndefined();
    expect(chain.available()).toBe(false);
    clock.now = new Date("2026-12-21T10:20:19Z");
    expect(chain.available()).toBe(false);
    // 20 s later Groq is back, though Gemini (paused 60 s) is not.
    clock.now = new Date("2026-12-21T10:20:20Z");
    groqDown = false;
    expect(chain.available()).toBe(true);
    expect(await chain.parse("Saka will score", { userTz: TZ, nowUtc: clock.now })).toEqual({ claim: { kind: "player_stat", player: "Saka", stat: "goals", op: "gte", n: 1 } });
    expect(hits.at(-1)).toBe("groq");
  });

  it("rotates_across_models_of_one_provider", async () => {
    // Each free model has its own daily allowance: one running out must not pause the others.
    const asked: string[] = [];
    const spent = new Set(["openai/gpt-oss-120b"]);
    const fetchFn = async (_u: string | URL | Request, init?: RequestInit) => {
      const model = JSON.parse(String(init?.body)).model as string;
      asked.push(model);
      return spent.has(model) ? new Response("daily limit", { status: 429, headers: { "retry-after": "864" } }) : ok(claimJson);
    };
    const clock = { now: new Date("2026-12-21T10:00:00Z") };
    const chain = new LlmChain(
      [
        { name: "groq", apiKey: "k", model: "openai/gpt-oss-120b" },
        { name: "groq", apiKey: "k", model: "openai/gpt-oss-20b" },
      ],
      fetchFn as typeof fetch,
      () => clock.now,
    );
    expect(await chain.parse("Saka will score", { userTz: TZ, nowUtc: clock.now })).toMatchObject({ claim: { player: "Saka" } });
    expect(await chain.parse("Saka will score", { userTz: TZ, nowUtc: clock.now })).toMatchObject({ claim: { player: "Saka" } });
    expect(asked).toEqual(["openai/gpt-oss-120b", "openai/gpt-oss-20b", "openai/gpt-oss-20b"]);
    // After its Retry-After the first model is tried again.
    spent.clear();
    clock.now = new Date(clock.now.getTime() + 864_000);
    await chain.parse("Saka will score", { userTz: TZ, nowUtc: clock.now });
    expect(asked.at(-1)).toBe("openai/gpt-oss-120b");
  });

  it("models_come_from_a_comma_separated_list", () => {
    const env = { GROQ_API_KEY: "k", GEMINI_API_KEY: "g", AGENT_MODEL_GROQ: "openai/gpt-oss-120b, qwen/qwen3.8-27b", AGENT_MODEL_GEMINI: "gemini-3.5-flash-lite" };
    expect(llmFromEnv(env).models()).toEqual(["groq:openai/gpt-oss-120b", "groq:qwen/qwen3.8-27b", "gemini:gemini-3.5-flash-lite"]);
  });

  it("llm_never_invents_a_day_nobody_said", async () => {
    // Seen live: "Saka will score" came back with when = today, so BanterAI looked only at today.
    const withDay = (when: string) => JSON.stringify({ type: "claim", claim: { kind: "player_stat", player: "Saka", stat: "goals", op: "gte", n: 1, when } });
    const chain = (when: string) => new LlmChain([{ name: "groq", apiKey: "k", model: "m" }], (async () => ok(withDay(when))) as typeof fetch);
    expect(await chain("2026-12-21").parse("Saka will score", { userTz: TZ, nowUtc: NOW })).toEqual({ claim: { kind: "player_stat", player: "Saka", stat: "goals", op: "gte", n: 1 } });
    expect(await chain("today").parse("Saka will score today", { userTz: TZ, nowUtc: NOW })).toMatchObject({ claim: { when: "today" } });
    expect(await chain("saturday").parse("Saka scores this weekend", { userTz: TZ, nowUtc: NOW })).toMatchObject({ claim: { when: "weekend" } }); // either day of it
    expect(await chain("2026-12-26").parse("Saka scores on Boxing Day", { userTz: TZ, nowUtc: NOW })).toMatchObject({ claim: { when: "2026-12-26" } });
  });

  it("invalid_llm_answer_is_not_trusted", async () => {
    const bad = JSON.stringify({ type: "claim", claim: { kind: "player_stat", player: "Saka", stat: "goals", op: "gte", n: -4 } });
    const chain = new LlmChain([{ name: "groq", apiKey: "k", model: "m" }], (async () => ok(bad)) as typeof fetch);
    expect(await chain.parse("Saka will score", { userTz: TZ, nowUtc: NOW })).toBeUndefined();
  });

  it("parse_falls_back_to_rules_without_llm", async () => {
    expect(await parseClaim("Saka will score", { userTz: TZ, nowUtc: NOW })).toEqual({ claim: { kind: "player_stat", player: "Saka", stat: "goals", op: "gte", n: 1 } });
    const down = new LlmChain([{ name: "groq", apiKey: "k", model: "m" }], (async () => new Response("", { status: 429 })) as typeof fetch);
    expect(await parseClaim("Saka will score", { userTz: TZ, nowUtc: NOW }, down)).toEqual({ claim: { kind: "player_stat", player: "Saka", stat: "goals", op: "gte", n: 1 } });
  });

  it("rules_get_a_second_look_when_the_llm_misses_a_plain_claim", async () => {
    const none = new LlmChain([{ name: "groq", apiKey: "k", model: "m" }], (async () => ok(JSON.stringify({ type: "none" }))) as typeof fetch);
    expect(await parseClaim("Saka will score", { userTz: TZ, nowUtc: NOW }, none)).toEqual({ claim: { kind: "player_stat", player: "Saka", stat: "goals", op: "gte", n: 1 } });
    expect(await parseClaim("lol", { userTz: TZ, nowUtc: NOW }, none)).toBeNull();
  });

  it("api_keys_never_go_in_the_url", async () => {
    const seen: { url: string; headers: Record<string, string> }[] = [];
    const fetchFn = async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(url), headers: init?.headers as Record<string, string> });
      return String(url).includes("groq") ? ok(claimJson) : gem(claimJson);
    };
    for (const name of ["groq", "gemini"] as const) {
      const chain = new LlmChain([{ name, apiKey: "secret-key", model: "m" }], fetchFn as typeof fetch);
      await chain.parse("Saka will score", { userTz: TZ, nowUtc: NOW });
    }
    expect(seen.map((s) => s.url).join(" ")).not.toContain("secret-key");
    expect(seen.every((s) => JSON.stringify(s.headers).includes("secret-key"))).toBe(true);
  });

  // AC11: >= 90% of 50+ recorded phrasings parse to the right market. Replays the recorded
  // answers (fixtures/llm-replay.json, made by `pnpm agent:eval <provider> --record`); set
  // AGENT_EVAL_LIVE=1 with a key to ask the live API instead.
  const phrasings = JSON.parse(readFileSync(new URL("../../fixtures/phrasings.json", import.meta.url), "utf8")) as { text: string; expect: Record<string, unknown> | Record<string, unknown>[] }[];
  const live = llmFromEnv(process.env.AGENT_EVAL_LIVE ? process.env : {});
  const replay = replayingFetch();
  it.skipIf(!live.available() && !replay.complete(phrasings.map((p) => p.text)))("llm_parse_accuracy_at_least_90_percent", async () => {
    expect(phrasings.length).toBeGreaterThanOrEqual(50);
    const chain = live.available() ? live : replay.chain();
    let right = 0;
    const wrong: string[] = [];
    for (const p of phrasings) {
      const got = await chain.parse(p.text, { userTz: TZ, nowUtc: NOW });
      if (matches(got, p.expect)) right++;
      else wrong.push(`${p.text} -> ${JSON.stringify(got)}`);
    }
    expect(right / phrasings.length, wrong.join("\n")).toBeGreaterThanOrEqual(0.9);
  }, 300_000);
});
