// BanterAI in a circle's chat (spec, Agent jobs):
// - @BanterAI always gets a reply: a draft card, a question, a refusal with the reason, an answer
//   about the open market, or what it can do.
// - Untagged claims become an unprompted offer at most every 5 messages (no gap in the demo circle), only in circles that
//   allow it and only while an LLM is available (spec D18: spotting pauses on the rule parser).
// - Follow-ups edit the open card without a tag.
// - Scheduled: a nudge 10 minutes before kickoff and a result announcement, each once.
// It reads odds and posts messages. It has no keys and sends no transactions (AC12).
import { and, eq, gt, inArray, isNotNull, isNull, lt, lte, sql } from "drizzle-orm";

import { postAgentMessage } from "../circles/service.js";
import type { Db } from "../db/client.js";
import { bets, circles, markets, messages, users } from "../db/schema.js";
import { isReplay, usd, type MarketsChain } from "../markets/service.js";
import { Limits } from "../limits.js";
import type { Hub } from "../stream/hub.js";
import { converse, hasOpenConversation, type AgentReply } from "./converse.js";
import type { DraftDeps } from "./draft.js";
import type { LlmChain } from "./llm.js";
import * as persona from "./persona.js";

/** Messages between unprompted offers, so BanterAI joins in without taking over (owner, 2026-12-22). */
export const OFFER_EVERY = 5;
const NUDGE_MS = 10 * 60_000;
/** Messages from one person that BanterAI thinks about in ten minutes; the AI behind it is a shared free tier. */
const ASKS = 30;
const ASKS_MS = 10 * 60_000;
const USD = 10_000_000n;

const MENTION = /@banterai\b[,:]?/gi;
/** Cheap check before spending LLM quota on an untagged message. */
const CLAIMISH = /\b(scor(?:e|es|ed|ing)|goals?|win(?:s|ning)?|won|beat(?:s|ing)?|smash(?:es|ing)?|thrash(?:es|ing)?|lose|loses|losing|draws?|drawing|over|under|book(?:ed|ing)|carded|cards?|yellow|red|sent off|start(?:s|ed|ing)?|bench(?:ed)?|dropped|play(?:s|ing)?|features?|injured|miss(?:es|ing)?|corners?|shots?|assist(?:s|ed|ing)?|clean sheet|btts|gg|brace|hat-?trick|half time|break|first|sav(?:e|es|ing)|conced(?:e|es|ing)|relegat(?:ed|ion)|go(?:es|ing)? down|top (?:4|four)|title|league|champions?|finish(?:es|ing)? (?:above|below|ahead))\b|\d\s*-\s*\d/i;
const EDITISH = /\b(make it|not|instead|change|rather|tomorrow|today|first|second|half)\b|\d/i;
const WIN_Q = /(?:what|how much)[^?]*\bwin\b[^?$\d]*\$?\s*(\d{1,6}(?:\.\d{1,2})?)/i;
const POOL_Q = /\b(pool|how much (?:is|dey) (?:in|inside))\b/i;

export type BanterAIDeps = {
  db: Db;
  hub: Hub;
  draft: DraftDeps;
  llm?: LlmChain;
  chain: Pick<MarketsChain, "quote" | "priceBps">;
  now: () => Date;
  /** Time zone for "today" and kickoff times; the app is Nigeria-first. */
  userTz?: string;
  log?: (msg: string, err?: unknown) => void;
};

/** Where BanterAI is speaking, and to whom (which matters only in the demo circle). */
type Listener = { circleId: string; authorId: string | null };

export type IncomingMessage = { id: string; circleId: string; authorId: string | null; kind: string; body: string };

/** Demo replays tell their own story, step by step (demo/replay.ts). */
const notReplay = sql`not ${isReplay}`;

/** Who was on the winning side and what each is paid: their shares, locked when they bet. */
export async function winnersOf(db: Db, marketId: string, outcome: "yes" | "no"): Promise<{ handle: string; amount: string }[]> {
  const rows = await db
    .select({ handle: users.handle, shares: sql<string>`sum(${bets.shares})` })
    .from(bets)
    .innerJoin(users, eq(users.id, bets.userId))
    .where(and(eq(bets.marketId, marketId), eq(bets.side, outcome)))
    .groupBy(users.handle);
  return rows.sort((a, b) => Number(BigInt(b.shares) - BigInt(a.shares))).map((r) => ({ handle: r.handle, amount: usd(BigInt(r.shares)) }));
}

/** News about a market is for whoever made it (in the demo circle, only them). */
const about = (m: { circleId: string | null; creatorId: string | null }): Listener => ({ circleId: m.circleId!, authorId: m.creatorId });

const toStroops = (dollars: string) => {
  const [whole, cents = ""] = dollars.split(".");
  return BigInt(whole) * USD + BigInt((cents + "00").slice(0, 2)) * (USD / 100n);
};

export class BanterAI {
  private tz: string;

  constructor(private d: BanterAIDeps) {
    this.tz = d.userTz ?? "Africa/Lagos";
  }

  private say(to: Listener, body: string, marketId: string | null = null) {
    return postAgentMessage(this.d.db, this.d.hub, to.circleId, body, this.d.now(), marketId, to.authorId);
  }

  private async reply(to: Listener, r: AgentReply) {
    if (r.type === "draft") {
      if (r.note) await this.say(to, r.note);
      await this.say(to, r.question, r.marketId);
    } else await this.say(to, r.text);
  }

  /** Called after every member message. Never throws: chat must not break because of BanterAI. */
  onMessage(m: IncomingMessage): Promise<void> {
    // One circle, one conversation: answer in the order people spoke. Circles don't wait on each other.
    const turn = (this.turns.get(m.circleId) ?? Promise.resolve()).then(async () => {
      await this.handle(m).catch((e) => (this.d.log ?? console.error)("BanterAI failed on a message", e));
    });
    this.turns.set(m.circleId, turn);
    void turn.then(() => this.turns.get(m.circleId) === turn && this.turns.delete(m.circleId));
    return turn;
  }
  private limits = new Limits();
  private turns = new Map<string, Promise<void>>();

  private async handle(m: IncomingMessage) {
    if (!m.authorId || m.kind !== "text") return;
    const tagged = /@banterai\b/i.test(m.body);
    const text = m.body.replace(MENTION, "").trim();
    const who = { circleId: m.circleId, userId: m.authorId, userTz: this.tz };

    if (tagged) {
      if (!this.limits.allow(`ask:${m.authorId}`, ASKS, ASKS_MS)) {
        if (this.limits.allow(`told:${m.authorId}`, 1, ASKS_MS)) await this.say(m, persona.SLOW_DOWN);
        return;
      }
      const win = text.match(WIN_Q);
      if (win) return this.answerWin(m, win[1]);
      if (POOL_Q.test(text)) return this.answerPool(m);
      let r: AgentReply | null;
      try {
        r = await converse(this.d, who, text);
      } catch (e) {
        (this.d.log ?? console.error)("BanterAI couldn't answer a tagged message", e);
        return this.say(m, persona.DATA_DOWN);
      }
      return this.reply(m, r ?? { type: "clarify", text: persona.HELP });
    }

    const now = this.d.now();
    const open = await hasOpenConversation(this.d.db, m.circleId, now);
    const offer = await this.mayOffer(m, text);
    if (!open && !offer) return;
    if (!this.limits.allow(`ask:${m.authorId}`, ASKS, ASKS_MS)) return;
    const r = await converse(this.d, who, text, {
      quiet: true,
      allowNew: offer,
      useLlm: offer || CLAIMISH.test(text) || EDITISH.test(text),
    });
    if (!r) return;
    await this.reply(m, r);
    if (offer && r.type === "draft") {
      const [cur] = await this.d.db.select({ seq: messages.seq }).from(messages).where(eq(messages.id, m.id));
      await this.d.db.update(circles).set({ agentLastOfferSeq: cur.seq }).where(eq(circles.id, m.circleId));
    }
  }

  /** An unprompted offer is allowed: circle listens, an LLM is up, it looks like a claim, and enough messages since the last. */
  private async mayOffer(m: IncomingMessage, text: string): Promise<boolean> {
    if (!this.d.llm?.available() || !CLAIMISH.test(text)) return false;
    const [c] = await this.d.db.select().from(circles).where(eq(circles.id, m.circleId));
    if (!c?.agentListens) return false;
    if (c.isDemo || c.agentLastOfferSeq === null) return true;
    const [cur] = await this.d.db.select({ seq: messages.seq }).from(messages).where(eq(messages.id, m.id));
    const [{ n }] = await this.d.db
      .select({ n: sql<number>`count(*)::int` })
      .from(messages)
      .where(and(eq(messages.circleId, m.circleId), isNotNull(messages.authorId), gt(messages.seq, c.agentLastOfferSeq), lt(messages.seq, cur.seq)));
    return n >= OFFER_EVERY;
  }

  /** The circle's open market people are most likely asking about: the latest one still taking bets. */
  private async openMarket(circleId: string) {
    const [m] = await this.d.db
      .select()
      .from(markets)
      .where(and(eq(markets.circleId, circleId), eq(markets.status, "open"), gt(markets.closeAt, this.d.now())))
      .orderBy(sql`${markets.createdAt} desc`)
      .limit(1);
    return m;
  }

  private async answerWin(to: Listener, dollars: string) {
    const m = await this.openMarket(to.circleId);
    if (!m) return this.say(to, persona.NO_OPEN_MARKET);
    const stake = toStroops(dollars);
    const [yes, no] = await Promise.all([this.d.chain.quote(m.onchainId, "yes", stake), this.d.chain.quote(m.onchainId, "no", stake)]);
    return this.say(to, persona.whatDoIWin(m.question, usd(stake), usd(yes), usd(no)));
  }

  private async answerPool(to: Listener) {
    const m = await this.openMarket(to.circleId);
    if (!m) return this.say(to, persona.NO_OPEN_MARKET);
    const [{ total }] = await this.d.db.select({ total: sql<string>`coalesce(sum(${bets.amount}), 0)` }).from(bets).where(eq(bets.marketId, m.id));
    const price = await this.d.chain.priceBps(m.onchainId);
    return this.say(to, persona.pool(m.question, usd(BigInt(total)), Math.round(price.yes / 100)));
  }

  /** Scheduled pass: nudges and announcements. */
  async tick(): Promise<void> {
    const now = this.d.now();
    const soon = await this.d.db
      .select()
      .from(markets)
      .where(and(eq(markets.status, "open"), isNotNull(markets.circleId), isNull(markets.nudgedAt), notReplay, gt(markets.closeAt, now), lte(markets.closeAt, new Date(now.getTime() + NUDGE_MS))));
    for (const m of soon) {
      const sides = new Set((await this.d.db.select({ side: bets.side }).from(bets).where(eq(bets.marketId, m.id))).map((b) => b.side));
      const empty = sides.size === 1 ? (sides.has("yes") ? "NO" : "YES") : undefined;
      await this.say(about(m), persona.nudge(m.question, m.closeAt.getTime() - now.getTime(), empty));
      await this.d.db.update(markets).set({ nudgedAt: now }).where(eq(markets.id, m.id));
    }

    const settled = await this.d.db
      .select()
      .from(markets)
      .where(and(inArray(markets.status, ["resolved_yes", "resolved_no", "void"]), isNotNull(markets.circleId), isNull(markets.announcedAt), notReplay));
    for (const m of settled) {
      const outcome = m.status === "void" ? "void" : m.status === "resolved_yes" ? "yes" : "no";
      const winners = outcome === "void" ? [] : await winnersOf(this.d.db, m.id, outcome);
      await this.say(about(m), persona.announce(m.question, outcome, winners));
      await this.d.db.update(markets).set({ announcedAt: now }).where(eq(markets.id, m.id));
    }
  }
}
