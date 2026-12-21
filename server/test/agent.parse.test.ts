import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { draftMarket, type DraftOutcome } from "../src/agent/draft.js";
import { fallbackParse } from "../src/agent/fallback.js";
import { LlmChain, llmFromEnv } from "../src/agent/llm.js";
import { openingOdds } from "../src/agent/odds.js";
import { parseClaim } from "../src/agent/parse.js";
import type { ParsedClaim } from "../src/agent/claim.js";
import type { MarketSubject } from "../src/resolver/rules.js";
import { NOW, TZ, draftDeps } from "./agentFixtures.js";
import { replayingFetch } from "./llmReplay.js";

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
    expect(d.liquidity).toBe(10_000_000_000n); // 1,000 test USD for a circle market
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
    expect(d.liquidity).toBe(50_000_000_000n);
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

  it("draft_uses_recent_matches_when_available", async () => {
    // Saka scored in 7 of the last 10: the market opens at 70% YES.
    const history = async () => Array.from({ length: 10 }, (_, i) => (i < 7 ? "yes" : "no") as "yes" | "no");
    const d = drafted(await draftMarket(claimOf("Saka will score"), ctx, draftDeps({ history })));
    expect(d.p0Bps).toBe(7000);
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
        return groqDown ? new Response("rate limited", { status: 429 }) : ok(claimJson);
      }
      hits.push("gemini");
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
    // Groq is paused until the next hour: it isn't asked again before then.
    await chain.parse("Saka will score", { userTz: TZ, nowUtc: clock.now });
    expect(hits).toEqual(["groq", "gemini", "gemini"]);
    // Gemini runs out too: no LLM left, the caller falls back to rules.
    geminiDown = true;
    expect(await chain.parse("Saka will score", { userTz: TZ, nowUtc: clock.now })).toBeUndefined();
    expect(chain.available()).toBe(false);
    // Next hour, both are tried again.
    clock.now = new Date("2026-12-21T11:00:00Z");
    groqDown = false;
    expect(chain.available()).toBe(true);
    expect(await chain.parse("Saka will score", { userTz: TZ, nowUtc: clock.now })).toEqual({ claim: { kind: "player_stat", player: "Saka", stat: "goals", op: "gte", n: 1 } });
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

  // AC11: >= 90% of 50+ recorded phrasings parse to the right market. Runs live with a key, or
  // from recorded answers (fixtures/llm-replay.json) once they exist.
  const phrasings = JSON.parse(readFileSync(new URL("../../fixtures/phrasings.json", import.meta.url), "utf8")) as { text: string; expect: Record<string, unknown> }[];
  const live = llmFromEnv(process.env);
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

/** Same kind and fields; names match on any shared word ("Saka" vs "Bukayo Saka"). */
function matches(got: unknown, want: Record<string, unknown>): boolean {
  if ("none" in want) return got === null; // plain chat: no market
  if (!got || typeof got !== "object") return false;
  if ("refuse" in want) return "refuse" in got;
  if ("clarify" in want) return "clarify" in got;
  if (!("claim" in got)) return false;
  const c = (got as { claim: Record<string, unknown> }).claim;
  const words = (v: unknown) => String(v).toLowerCase().normalize("NFD").replace(/[^a-z0-9 ]/g, "").split(" ");
  return Object.entries(want).every(([k, v]) => {
    if (["player", "team", "opponent"].includes(k)) return words(v).some((w) => words(c[k]).includes(w));
    return c[k] === v;
  });
}
