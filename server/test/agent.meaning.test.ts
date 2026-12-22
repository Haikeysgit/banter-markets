// BanterAI must never quietly swap a claim for a different one (owner, 2026-12-22: "Haaland will not
// play" became "Will Haaland start?"). Whatever the claim, the finished question is compared with
// what was said before anyone sees it: same meaning, the opposite side, or a different claim.
import { isNull } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";

import { BanterAI } from "../src/agent/behaviors.js";
import { draftMarket, type DraftOutcome } from "../src/agent/draft.js";
import { fallbackParse } from "../src/agent/fallback.js";
import { LlmChain } from "../src/agent/llm.js";
import * as persona from "../src/agent/persona.js";
import { postMessage } from "../src/circles/service.js";
import { createDb } from "../src/db/client.js";
import { circleMembers, circles, markets, messages, users } from "../src/db/schema.js";
import type { Fixture, MatchStats, PlayerStat } from "../src/football/types.js";
import { isAbsent, settle, type MarketSpec } from "../src/resolver/rules.js";
import { Hub } from "../src/stream/hub.js";
import { NOW, TZ, draftDeps } from "./agentFixtures.js";

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

type Verdict = { meaning: "same" | "opposite" | "different"; missing?: string };
/** One model reads the claim, then judges the finished question. `verdict` undefined: it's out of quota. */
function llmWith(claim: object, verdict?: Verdict, extra: object = {}) {
  const judged: { said: string; question: string; rule: string; earlier?: string }[] = [];
  const fetchFn = (async (_u: string, init?: RequestInit) => {
    const user = JSON.parse(JSON.parse(String(init?.body)).messages.at(-1).content);
    if ("question" in user) {
      judged.push(user);
      if (!verdict) return new Response("", { status: 429 });
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(verdict) } }] }));
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ type: "claim", claim, ...extra }) } }] }));
  }) as unknown as typeof fetch;
  return { llm: new LlmChain([{ name: "groq", apiKey: "k", model: "m" }], fetchFn), judged };
}

async function chat(llm: LlmChain) {
  const made = await createDb({ memory: true });
  close = made.close;
  const db = made.db;
  const [ada] = await db.insert(users).values({ handle: "ada", accountAddress: "CADA", signerKind: "passkey" }).returning();
  const [circle] = await db.insert(circles).values({ name: "Yaba", inviteCode: "YABA01", ownerId: ada.id }).returning();
  await db.insert(circleMembers).values({ circleId: circle.id, userId: ada.id, role: "owner" });
  const hub = new Hub();
  const ai = new BanterAI({ db, hub, draft: draftDeps(), llm, chain: { quote: async () => 0n, priceBps: async () => ({ yes: 5000, no: 5000 }) }, now: () => NOW });
  return {
    db,
    say: async (text: string) => {
      const m = await postMessage(db, hub, ada.id, circle.id, text, NOW);
      await ai.onMessage({ id: m.id, circleId: circle.id, authorId: ada.id, kind: "text", body: text });
    },
    said: () => db.select().from(messages).where(isNull(messages.authorId)).orderBy(messages.seq),
  };
}

const SCORES = { kind: "player_stat", player: "Saka", stat: "goals", op: "gte", n: 1 };

describe("the finished question is compared with what was said", () => {
  it("a_changed_meaning_is_admitted_before_the_card", async () => {
    const { llm, judged } = llmWith(SCORES, { meaning: "different", missing: "whether the goal is a header" });
    const t = await chat(llm);
    await t.say("@BanterAI Saka will score a header");
    const said = await t.said();
    expect(judged).toEqual([{ said: "Saka will score a header", question: "Will Bukayo Saka score in that match?", rule: expect.stringContaining("YES if"), facts: [expect.stringMatching(/Bukayo Saka plays for Arsenal now/), expect.any(String)] }]);
    expect(said).toHaveLength(2);
    expect(said[0].body).toBe(persona.closest("whether the goal is a header"));
    expect(said[1].marketId).not.toBeNull();
  });

  it("a_matching_question_gets_just_the_card", async () => {
    const { llm } = llmWith(SCORES, { meaning: "same" });
    const t = await chat(llm);
    await t.say("@BanterAI Saka will score");
    expect((await t.said()).map((m) => m.kind)).toEqual(["market_card"]);
  });

  it("a_no_claim_is_told_which_side_it_is", async () => {
    const { llm } = llmWith(SCORES, { meaning: "opposite" });
    const t = await chat(llm);
    await t.say("@BanterAI Saka no go score");
    const said = await t.said();
    expect(said[0].body).toBe(persona.NO_SIDE);
    expect(said[1].marketId).not.toBeNull();
  });

  // Live, 2026-12-22: "Konsa will score in his next game" was told the market left out "against
  // Crystal Palace", which is his next game.
  it.each(["the specific opponent and match", "against Everton", "the opponent, Everton"])("naming_the_next_opponent_is_not_a_change: %s", async (missing) => {
    const { llm } = llmWith(SCORES, { meaning: "different", missing });
    const t = await chat(llm);
    await t.say("@BanterAI Saka will score in his next game");
    expect((await t.said()).map((m) => m.kind)).toEqual(["market_card"]);
  });

  it("an_opponent_they_named_stays_in_the_question", async () => {
    // And a real difference that happens to mention the opponent still counts.
    const { llm, judged } = llmWith(SCORES, { meaning: "different", missing: "scoring a header against Everton" });
    const t = await chat(llm);
    await t.say("@BanterAI Saka will head one in against Everton");
    expect(judged[0].question).toBe("Will Bukayo Saka score against Everton?");
    expect(await t.said()).toHaveLength(2);
  });

  it("an_unprompted_offer_with_another_meaning_is_never_made", async () => {
    const { llm } = llmWith(SCORES, { meaning: "different", missing: "the header" });
    const t = await chat(llm);
    await t.say("Saka will score a header");
    expect(await t.said()).toHaveLength(0);
    expect(await t.db.select().from(markets)).toHaveLength(0); // and no stray draft is left behind
  });

  it("the_readers_own_doubt_counts_when_the_check_is_unavailable", async () => {
    const { llm } = llmWith(SCORES, undefined, { lost: "the header" });
    const t = await chat(llm);
    await t.say("@BanterAI Saka will score a header");
    expect((await t.said())[0].body).toBe(persona.closest("the header"));
  });

  it("an_edit_is_judged_together_with_the_card_it_changes", async () => {
    // "make it 2+" means nothing alone, so the judge is told what was open before.
    const { llm, judged } = llmWith({ ...SCORES, n: 2 }, { meaning: "same" }, { edit: true });
    const t = await chat(llm);
    await t.say("@BanterAI Saka will score");
    await t.say("make it 2+");
    expect(judged[0]).not.toHaveProperty("earlier");
    expect(judged[1]).toMatchObject({ said: "make it 2+", earlier: expect.stringMatching(/Saka score/) });
    expect((await t.said()).every((m) => m.marketId)).toBe(true); // a faithful edit needs no comment
  });

  it("an_edit_that_changes_the_meaning_is_admitted_too", async () => {
    // Live, 2026-12-22: with a card open, "Haaland will score a header" was taken as an edit and
    // the header was dropped without a word.
    const { llm } = llmWith(SCORES, { meaning: "different", missing: "whether it's a header" }, { edit: true });
    const t = await chat(llm);
    await t.say("@BanterAI Saka will play");
    await t.say("@BanterAI Saka will score a header");
    expect((await t.said()).at(-2)!.body).toBe(persona.closest("whether it's a header"));
  });

  it("a_note_the_reader_misplaces_inside_the_claim_still_counts", async () => {
    const { llm } = llmWith({ ...SCORES, lost: "the header" });
    const t = await chat(llm);
    await t.say("@BanterAI Saka will score a header");
    expect((await t.said())[0].body).toBe(persona.closest("the header"));
  });
});

const ctx = { userTz: TZ, nowUtc: NOW, circleId: "c", creatorId: "u" };
const drafted = (o: DraftOutcome) => {
  if (!("draft" in o)) throw new Error(JSON.stringify(o));
  return o.draft;
};
const spec = (o: DraftOutcome) => (drafted(o).subject as { spec: MarketSpec }).spec;

describe("a busy chat", () => {
  it("messages_sent_together_are_answered_in_order", async () => {
    // The first answer takes longest; the second must still wait for it.
    let n = 0;
    const fetchFn = (async (_u: string, init?: RequestInit) => {
      const user = JSON.parse(JSON.parse(String(init?.body)).messages.at(-1).content);
      if ("question" in user) return new Response(JSON.stringify({ choices: [{ message: { content: '{"meaning":"same"}' } }] }));
      if (n++ === 0) await new Promise((r) => setTimeout(r, 300));
      const claim = /play/.test(user.message) ? { kind: "player_plays", player: "Saka" } : { kind: "team_win", team: "Chelsea" };
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ type: "claim", claim }) } }] }));
    }) as unknown as typeof fetch;
    const t = await chat(new LlmChain([{ name: "groq", apiKey: "k", model: "m" }], fetchFn));
    await Promise.all([t.say("@BanterAI Saka will play"), t.say("@BanterAI Chelsea will win")]);
    expect((await t.said()).map((m) => m.body)).toEqual([expect.stringMatching(/Saka play/), expect.stringMatching(/Chelsea beat/)]);
  });
});

describe("claims that had no market of their own", () => {
  it("playing_is_not_the_same_as_starting", async () => {
    const d = drafted(await draftMarket({ kind: "player_plays", player: "Saka" }, ctx, draftDeps()));
    expect(d.question).toBe("Will Bukayo Saka play against Everton?");
    expect(d.ruleText).toMatch(/comes on as a substitute/);
  });

  it("winning_margin_and_team_goals", async () => {
    const by = await draftMarket({ kind: "win_by", team: "Arsenal", n: 3 }, ctx, draftDeps());
    expect(drafted(by).question).toBe("Will Arsenal beat Everton by 3+ goals?");
    expect(spec(by)).toEqual({ kind: "win_by", teamKey: "arsenal", n: 3 });
    const goals = await draftMarket({ kind: "team_stat", team: "Arsenal", stat: "goals", op: "gte", n: 3 }, ctx, draftDeps());
    expect(drafted(goals).question).toBe("Will Arsenal have 3+ goals against Everton?");
  });

  it("not_losing_is_the_no_side_of_the_other_team_winning", async () => {
    const d = await draftMarket({ kind: "unbeaten", team: "Arsenal" }, ctx, draftDeps());
    expect(drafted(d).question).toBe("Will Everton beat Arsenal?");
  });

  it("the_rule_parser_knows_play_and_not", () => {
    const claim = (t: string) => (fallbackParse(t) as { claim: object } | null)?.claim;
    expect(claim("Haaland will play")).toEqual({ kind: "player_plays", player: "Haaland" });
    expect(claim("Haaland will not play next game")).toEqual({ kind: "player_plays", player: "Haaland" });
    expect(claim("Haaland won't start")).toEqual({ kind: "player_starts", player: "Haaland" });
    expect(claim("Haaland will be benched")).toEqual({ kind: "player_starts", player: "Haaland" });
    expect(claim("Saka no go score")).toEqual({ kind: "player_stat", player: "Saka", stat: "goals", op: "gte", n: 1 });
  });
});

const row = (over: Partial<PlayerStat>): PlayerStat => ({
  playerKey: "p", name: "Bukayo Saka", teamKey: "arsenal", started: true, played: true, minutes: 90, goals: 0, penaltyGoals: 0, ownGoals: 0, assists: 0,
  yellow: 0, red: 0, shots: 0, shotsOnTarget: 0, foulsCommitted: 0, foulsWon: 0, offsides: 0, saves: null, ...over,
});
const done = (home: number, away: number): Fixture => ({
  key: "arsenal|everton|2026-12-22", league: "eng.1", providerIds: { espn: "eng.1:1" }, home: { key: "arsenal", name: "Arsenal" }, away: { key: "everton", name: "Everton" },
  kickoffUtc: NOW, status: "finished", score90: { home, away },
});
const data = (players: PlayerStat[]): MatchStats => ({ players, teams: [], events: [] });

describe("settling them", () => {
  const plays: MarketSpec = { kind: "player_plays", player: { name: "Bukayo Saka", teamKey: "arsenal" } };
  it("a_substitute_played_but_did_not_start", () => {
    const sub = data([row({ started: false, played: true, minutes: 10 })]);
    expect(settle(plays, done(1, 0), sub)).toBe("yes");
    expect(settle({ kind: "player_starts", player: plays.player }, done(1, 0), sub)).toBe("no");
    expect(settle(plays, done(1, 0), data([row({ started: false, played: false, minutes: 0 })]))).toBe("no");
  });

  it("a_player_missing_from_one_source_is_absent_not_settled_alone", () => {
    const squad = data(Array.from({ length: 18 }, (_, i) => row({ name: `Other Player${i}`, playerKey: `o${i}` })));
    expect(settle(plays, done(1, 0), squad)).toBe("unknown"); // could be a spelling we don't know
    expect(isAbsent(plays, squad)).toBe(true);
    expect(isAbsent(plays, data([]))).toBe(false); // no line-up at all says nothing
  });

  it("margin_and_team_goals_use_the_90_minute_score", () => {
    expect(settle({ kind: "win_by", teamKey: "arsenal", n: 3 }, done(3, 0), data([]))).toBe("yes");
    expect(settle({ kind: "win_by", teamKey: "arsenal", n: 3 }, done(3, 1), data([]))).toBe("no");
    expect(settle({ kind: "win_by", teamKey: "everton", n: 1 }, done(3, 1), data([]))).toBe("no");
    expect(settle({ kind: "team_stat", teamKey: "everton", stat: "goals", op: "gte", n: 1 }, done(3, 1), data([]))).toBe("yes");
  });
});
