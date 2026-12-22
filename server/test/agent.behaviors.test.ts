import { and, eq, isNull } from "drizzle-orm";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import { BanterAI } from "../src/agent/behaviors.js";
import { LlmChain } from "../src/agent/llm.js";
import * as persona from "../src/agent/persona.js";
import { postMessage } from "../src/circles/service.js";
import { createDb, type Db } from "../src/db/client.js";
import { bets, circleMembers, circles, markets, messages, payouts, users } from "../src/db/schema.js";
import { Hub, type StreamEvent } from "../src/stream/hub.js";
import { NOW, draftDeps } from "./agentFixtures.js";

const USD = 10_000_000n;
const MIN = 60_000;

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

/** An LLM that knows a few claims and calls everything else plain chat. */
function fakeLlm(known: Record<string, object>) {
  const seen: string[] = [];
  const fetchFn = async (_u: string | URL | Request, init?: RequestInit) => {
    const user = JSON.parse(JSON.parse(String(init?.body)).messages.at(-1).content);
    // The second look at a finished question (agent.meaning.test.ts) isn't a chat message.
    if ("question" in user) return new Response(JSON.stringify({ choices: [{ message: { content: '{"meaning":"same"}' } }] }));
    const msg = user.message as string;
    seen.push(msg);
    const claim = Object.entries(known).find(([k]) => msg.includes(k))?.[1];
    const content = JSON.stringify(claim ? { type: "claim", claim } : { type: "none" });
    return new Response(JSON.stringify({ choices: [{ message: { content } }] }));
  };
  return { llm: new LlmChain([{ name: "groq", apiKey: "k", model: "m" }], fetchFn as typeof fetch), seen };
}

async function setup(opts: { llm?: LlmChain; listens?: boolean; espnDown?: boolean } = {}) {
  const made = await createDb({ memory: true });
  close = made.close;
  const db = made.db;
  const [ada] = await db.insert(users).values({ handle: "ada", accountAddress: "CADA", signerKind: "passkey" }).returning();
  const [tunde] = await db.insert(users).values({ handle: "tunde", accountAddress: "CTUNDE", signerKind: "passkey" }).returning();
  const [circle] = await db.insert(circles).values({ name: "Yaba Ballers", inviteCode: "YABA01", ownerId: ada.id, agentListens: opts.listens ?? true }).returning();
  await db.insert(circleMembers).values([{ circleId: circle.id, userId: ada.id, role: "owner" }, { circleId: circle.id, userId: tunde.id }]);
  const hub = new Hub();
  const events: StreamEvent[] = [];
  hub.subscribe([`circle:${circle.id}`], undefined, (e: StreamEvent) => events.push(e));
  const clock = { now: NOW };
  const chain = {
    // $10 on YES pays $19.90; on NO $20.40.
    quote: async (_id: Buffer, side: "yes" | "no", amount: bigint) => (amount * (side === "yes" ? 199n : 204n)) / 100n,
    priceBps: async () => ({ yes: 5025, no: 4975 }),
  };
  const draft = draftDeps();
  if (opts.espnDown) draft.espn = { ...draft.espn, getFixtures: async () => { throw new Error("403 from site.api.espn.com"); } };
  const ai = new BanterAI({ db, hub, draft, llm: opts.llm, chain, now: () => clock.now, log: opts.espnDown ? () => {} : undefined });
  const say = async (text: string, who = ada.id) => {
    const m = await postMessage(db, hub, who, circle.id, text, clock.now);
    await ai.onMessage({ id: m.id, circleId: circle.id, authorId: who, kind: "text", body: text });
  };
  const agentSaid = async () =>
    db.select().from(messages).where(and(eq(messages.circleId, circle.id), isNull(messages.authorId))).orderBy(messages.seq);
  return { db, hub, events, ada, tunde, circle, clock, ai, say, agentSaid };
}

async function openMarket(db: Db, circleId: string, closeAt: Date, status: "open" | "resolved_yes" = "open") {
  const [m] = await db
    .insert(markets)
    .values({
      onchainId: Buffer.alloc(32, 7),
      circleId,
      question: "Will Bukayo Saka score against Everton?",
      kind: "player_stat",
      subject: {},
      ruleText: "rule",
      sourceMode: "dual",
      closeAt,
      status,
      liquidity: 10_000n * USD,
      p0Bps: 5000,
      metaHash: Buffer.alloc(32, 1),
    })
    .returning();
  return m;
}

describe("BanterAI in the chat", () => {
  it("mention_creates_draft_card", async () => {
    const t = await setup();
    await t.say("@BanterAI Saka will score");
    const [card] = await t.agentSaid();
    expect(card.kind).toBe("market_card");
    expect(card.marketId).not.toBeNull();
    expect(card.body).toMatch(/Bukayo Saka/);
    const [m] = await t.db.select().from(markets).where(eq(markets.id, card.marketId!));
    expect(m.status).toBe("draft"); // nothing on-chain until a member taps Create
    expect(t.events.some((e) => e.type === "message" && (e.data as { marketId?: string }).marketId === card.marketId)).toBe(true);
  });

  it("mention_always_gets_a_reply", async () => {
    const t = await setup();
    await t.say("@BanterAI how far?");
    const [reply] = await t.agentSaid();
    expect(reply.kind).toBe("agent");
    expect(reply.body).toMatch(/Saka scores/); // shows what it can do
    await t.say("@BanterAI Saka is the best player");
    expect((await t.agentSaid()).at(-1)!.body).toMatch(/opinion/);
  });

  it("followup_without_mention_edits_the_open_card", async () => {
    const t = await setup();
    await t.say("@BanterAI Saka will score");
    const [card] = await t.agentSaid();
    await t.say("make it 2+", t.tunde.id);
    const after = await t.agentSaid();
    expect(after).toHaveLength(2);
    expect(after[1].marketId).toBe(card.marketId); // same card, updated
    expect(after[1].body).toMatch(/2\+ goals/);
  });

  const TWO_CLAIMS = {
    "Saka will score": { kind: "player_stat", player: "Saka", stat: "goals", op: "gte", n: 1 },
    "Haaland scores 2": { kind: "player_stat", player: "Haaland", stat: "goals", op: "gte", n: 2 },
  };

  it("offers_again_only_after_5_more_messages", async () => {
    const t = await setup({ llm: fakeLlm(TWO_CLAIMS).llm });
    await t.say("Saka will score, I'm sure");
    expect(await t.agentSaid()).toHaveLength(1); // unprompted offer
    await t.say("Haaland scores 2 tonight", t.tunde.id);
    expect(await t.agentSaid()).toHaveLength(1); // too soon for another
    for (let i = 0; i < 3; i++) await t.say(`lol ${i}`);
    await t.say("Haaland scores 2 tonight", t.tunde.id);
    expect(await t.agentSaid()).toHaveLength(1); // 4 messages in between: still too soon
    await t.say("Haaland scores 2 tonight", t.tunde.id);
    expect(await t.agentSaid()).toHaveLength(2); // 5 in between
  });

  it("the_demo_circle_answers_every_claim_it_can_settle", async () => {
    // A judge types two or three messages, not twenty (owner, 2026-12-22).
    const t = await setup({ llm: fakeLlm(TWO_CLAIMS).llm });
    await t.db.update(circles).set({ isDemo: true }).where(eq(circles.id, t.circle.id));
    await t.say("Saka will score, I'm sure");
    await t.say("Haaland scores 2 tonight", t.tunde.id);
    expect(await t.agentSaid()).toHaveLength(2);
    await t.say("lol what a day");
    expect(await t.agentSaid()).toHaveLength(2); // plain chat is still left alone
  });

  it("everyday_ways_of_making_a_claim_reach_the_ai", async () => {
    // The owner's message on 2026-12-22 got no answer: the filter knew "bench" but not "benched".
    const lines = [
      "I think Haaland has every chance to be benched in his next game",
      "Haaland is not starting",
      "Palmer is scoring tomorrow",
      "Arsenal are winning the league",
      "United are getting relegated",
      "City will finish top four",
      "Chelsea go lose am",
      "Rice will be sent off",
    ];
    const { llm, seen } = fakeLlm({});
    const t = await setup({ llm });
    for (const l of lines) await t.say(l);
    expect(seen).toEqual(lines);
    await t.say("lol good morning everybody");
    expect(seen).toHaveLength(lines.length); // plain chat still costs nothing
  });

  it("a_tagged_message_gets_an_answer_even_when_football_data_is_down", async () => {
    const t = await setup({ espnDown: true });
    await t.say("@BanterAI Saka will score");
    const said = await t.agentSaid();
    expect(said).toHaveLength(1);
    expect(said[0].body).toBe(persona.DATA_DOWN);
  });

  it("an_untagged_claim_stays_quiet_when_football_data_is_down", async () => {
    const { llm } = fakeLlm({ "Saka will score": { kind: "player_stat", player: "Saka", stat: "goals", op: "gte", n: 1 } });
    const t = await setup({ llm, espnDown: true });
    await t.say("Saka will score");
    expect(await t.agentSaid()).toHaveLength(0);
  });

  it("listen_toggle_off_stops_offers_but_not_mentions", async () => {
    const { llm } = fakeLlm({ "Saka will score": { kind: "player_stat", player: "Saka", stat: "goals", op: "gte", n: 1 } });
    const t = await setup({ llm, listens: false });
    await t.say("Saka will score");
    expect(await t.agentSaid()).toHaveLength(0);
    await t.say("@BanterAI Saka will score");
    expect(await t.agentSaid()).toHaveLength(1);
  });

  it("spotting_pauses_without_an_llm_but_mentions_work", async () => {
    const t = await setup(); // no LLM key, or quota spent
    await t.say("Saka will score");
    expect(await t.agentSaid()).toHaveLength(0);
    await t.say("@BanterAI Saka will score");
    expect((await t.agentSaid())[0].kind).toBe("market_card");
  });

  it("plain_chat_never_reaches_the_llm", async () => {
    const { llm, seen } = fakeLlm({});
    const t = await setup({ llm });
    for (const text of ["lol", "who's buying suya?", "I'm on my way", "😂😂"]) await t.say(text);
    expect(seen).toEqual([]); // free quota is for claims, not jokes
  });

  it("plain_chat_with_an_open_card_never_reaches_the_llm", async () => {
    const { llm, seen } = fakeLlm({ "Saka will score": { kind: "player_stat", player: "Saka", stat: "goals", op: "gte", n: 1 } });
    const t = await setup({ llm });
    await t.say("@BanterAI Saka will score");
    expect(seen).toHaveLength(1);
    for (const text of ["lol", "who's buying suya?", "I'm on my way"]) await t.say(text);
    expect(seen).toHaveLength(1); // the open card doesn't make every message an LLM call
  });

  it("answers_what_do_i_win_from_live_quote", async () => {
    const t = await setup();
    await openMarket(t.db, t.circle.id, new Date(NOW.getTime() + 60 * MIN));
    await t.say("@BanterAI what do I win with $10?");
    const reply = (await t.agentSaid()).at(-1)!;
    expect(reply.body).toMatch(/\$10\.00 on YES pays \$19\.90/);
    expect(reply.body).toMatch(/\$10\.00 on NO pays \$20\.40/);
  });

  it("question_with_no_open_market_says_so", async () => {
    const t = await setup();
    await t.say("@BanterAI what do I win with $10?");
    expect((await t.agentSaid()).at(-1)!.body).toMatch(/no open market/i);
  });
});

describe("BanterAI scheduled messages", () => {
  it("nudge_sent_once_10_min_before_kickoff", async () => {
    const t = await setup();
    const m = await openMarket(t.db, t.circle.id, new Date(NOW.getTime() + 11 * MIN));
    await t.db.insert(bets).values({ marketId: m.id, userId: t.ada.id, side: "yes", amount: 10n * USD, shares: 19n * USD, yesBpsAfter: 5200, txHash: "t1" });
    await t.ai.tick();
    expect(await t.agentSaid()).toHaveLength(0); // 11 minutes out: not yet
    t.clock.now = new Date(NOW.getTime() + 1 * MIN);
    await t.ai.tick();
    const said = await t.agentSaid();
    expect(said).toHaveLength(1);
    expect(said[0].body).toMatch(/closes in 10 minutes/);
    expect(said[0].body).toMatch(/nobody on NO/i); // one side is empty
    await t.ai.tick();
    expect(await t.agentSaid()).toHaveLength(1); // once per market
  });

  it("nudge_says_the_real_time_left", async () => {
    // A market opened just before the close must not claim there are 10 minutes.
    const t = await setup();
    await openMarket(t.db, t.circle.id, new Date(NOW.getTime() + 2 * MIN));
    await t.ai.tick();
    expect((await t.agentSaid())[0].body).toMatch(/closes in 2 minutes/);
  });

  it("announce_after_resolve_names_winners", async () => {
    const t = await setup();
    const m = await openMarket(t.db, t.circle.id, new Date(NOW.getTime() - 120 * MIN), "resolved_yes");
    await t.db.insert(bets).values([
      { marketId: m.id, userId: t.ada.id, side: "yes", amount: 10n * USD, shares: 199n * USD / 10n, yesBpsAfter: 5200, txHash: "t1" },
      { marketId: m.id, userId: t.tunde.id, side: "no", amount: 20n * USD, shares: 40n * USD, yesBpsAfter: 4900, txHash: "t2" },
    ]);
    await t.db.insert(payouts).values({ eventId: "e1", marketId: m.id, userId: t.ada.id, address: "CADA", amount: 199n * USD / 10n, txHash: "p1" });
    await t.ai.tick();
    const [msg] = await t.agentSaid();
    expect(msg.body).toMatch(/YES/);
    expect(msg.body).toMatch(/@ada/);
    expect(msg.body).toMatch(/\$19\.90/);
    expect(msg.body).not.toMatch(/@tunde/); // losers aren't named
    await t.ai.tick();
    expect(await t.agentSaid()).toHaveLength(1); // once
  });
});

describe("BanterAI rules", () => {
  it("persona_copy_has_no_pressure_phrases", () => {
    const banned = /\b(bet more|double down|go all in|all-in|don'?t miss out|last chance|chase|win back|can'?t lose|guaranteed|sure win|easy money)\b/i;
    const lines = persona.allCopySamples();
    expect(lines.length).toBeGreaterThan(10);
    for (const line of lines) expect(line, line).not.toMatch(banned);
  });

  it("agent_module_imports_no_signing_code", () => {
    // AC12: nothing the agent loads can reach a signing key or submit a transaction.
    const src = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
    const forbidden = ["chain/keys.ts", "chain/sponsor.ts", "chain/invoke.ts", "chain/smartAccount.ts", "chain/markets.ts"].map((f) => join(src, f));
    const seen = new Set<string>();
    const visit = (file: string) => {
      if (seen.has(file)) return;
      seen.add(file);
      for (const m of readFileSync(file, "utf8").matchAll(/from\s+"(\.{1,2}\/[^"]+)\.js"/g)) visit(resolve(dirname(file), `${m[1]}.ts`));
    };
    for (const f of readdirSync(join(src, "agent"))) visit(join(src, "agent", f));
    expect([...seen].filter((f) => forbidden.includes(f))).toEqual([]);
    for (const f of seen) expect(readFileSync(f, "utf8"), f).not.toMatch(/Keypair\.(fromSecret|random)|secretKey\(/);
  });
});
