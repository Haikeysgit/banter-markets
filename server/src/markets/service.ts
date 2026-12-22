// Markets: drafts become live on-chain markets; bets are checked, prepared for signing and
// submitted with sponsored fees. Bet rows themselves are written only by the indexer.
import { and, desc, eq, gt, gte, inArray, isNull, lt, sql } from "drizzle-orm";
import { createHash, randomBytes } from "node:crypto";

import { HttpError } from "../accounts/service.js";
import { ContractCallError, ContractError, SponsorRefused } from "../chain/errors.js";
import { EXPLORER } from "../chain/explorer.js";
import type { SendHooks } from "../chain/lanes.js";
import { isMember } from "../circles/service.js";
import type { Db } from "../db/client.js";
import { agentState, betSubmissions, bets, faucetGrants, markets, payouts, users, withdrawals } from "../db/schema.js";
import { RISKY_BET } from "../agent/persona.js";
import { artFor } from "../football/art.js";
import type { MarketSubject } from "../resolver/rules.js";
import { leagueFor } from "../football/leagues.js";
import { teamName } from "../football/names.js";
import type { Hub } from "../stream/hub.js";
import { betLedger, invocationHash, type Settled, type TxOutcome } from "./submissions.js";

export type { TxOutcome };
export type Side = "yes" | "no";

/** What the chain must do for this service. The real one wraps chain/markets.ts. */
export type MarketsChain = {
  createMarket(m: { onchainId: Buffer; closeTs: number; liquidity: bigint; p0Bps: number; metaHash: Buffer }, urgent?: boolean): Promise<string>;
  quote(onchainId: Buffer, side: Side, amount: bigint): Promise<bigint>;
  priceBps(onchainId: Buffer): Promise<{ yes: number; no: number }>;
  prepareBuy(p: { buyer: string; onchainId: Buffer; side: Side; amount: bigint; minShares: bigint }): Promise<{ authEntries: string[]; invocation: string; expirationLedger: number }>;
  submitBuy(signedAuth: string[], invocation: string, caller: { userId: string; account: string; ip?: string; system?: boolean }, hooks?: SendHooks): Promise<{ hash: string; shares: bigint }>;
  balanceOf(address: string): Promise<bigint>;
  /** A sponsored test USD transfer for withdrawals, prepared for the user's signature. */
  prepareTransfer?(t: { from: string; to: string; amount: bigint }): Promise<{ authEntries: string[]; invocation: string; expirationLedger: number }>;
  submitTransfer?(signedAuth: string[], invocation: string, caller: { userId: string; account: string; ip?: string }, hooks?: SendHooks): Promise<{ hash: string }>;
  /** What became of a transaction sent earlier. */
  txOutcome?(hash: string): Promise<TxOutcome>;
};

/** A market the agent drafted (Task 13 produces these). */
export type MarketDraft = {
  circleId: string | null;
  creatorId: string | null;
  question: string;
  kind: string;
  subject: Record<string, unknown>;
  ruleText: string;
  sourceMode: "dual" | "single";
  closeAt: Date;
  liquidity: bigint;
  p0Bps: number;
};

type User = typeof users.$inferSelect;
type Market = typeof markets.$inferSelect;

const DAY_MS = 24 * 60 * 60 * 1000;
const STROOPS = /^[1-9]\d{0,18}$/;

/** "$1,234.56" from stroops (7 decimals), cents truncated so a balance is never overstated. */
export function usd(stroops: bigint): string {
  const neg = stroops < 0n;
  const cents = (neg ? -stroops : stroops) / 100_000n;
  const whole = (cents / 100n).toLocaleString("en-US");
  return `${neg ? "-" : ""}$${whole}.${String(cents % 100n).padStart(2, "0")}`;
}

/** Demo replays of finished matches settle themselves (demo/replay.ts); the live jobs skip them. */
export const isReplay = sql`coalesce((${markets.subject}->>'replay')::boolean, false)`;

/** Hash of exactly what the market says; stored on-chain so anyone can check the terms. */
function metaHash(d: MarketDraft): Buffer {
  const canonical = JSON.stringify([d.question, d.ruleText, d.kind, d.subject, d.closeAt.toISOString(), d.sourceMode]);
  return createHash("sha256").update(canonical).digest();
}

export async function insertDraft(db: Db, d: MarketDraft): Promise<Market> {
  const [m] = await db
    .insert(markets)
    .values({ ...d, onchainId: randomBytes(32), metaHash: metaHash(d), status: "draft" })
    .returning();
  return m;
}

const editing = new Map<string, Promise<unknown>>();

/**
 * Rewrite a draft that hasn't been created yet (a follow-up edit). Returns undefined if it is live
 * or on its way to the chain: what was sent there is final. New terms get a new on-chain id.
 */
export async function replaceDraft(db: Db, id: string, d: MarketDraft): Promise<Market | undefined> {
  if (opening.has(id)) return undefined;
  const edit = db
    .update(markets)
    .set({ ...d, metaHash: metaHash(d), onchainId: randomBytes(32) })
    .where(and(eq(markets.id, id), eq(markets.status, "draft")))
    .returning()
    .execute();
  editing.set(id, edit);
  try {
    return (await edit)[0];
  } finally {
    if (editing.get(id) === edit) editing.delete(id);
  }
}

async function loadMarket(db: Db, id: string): Promise<Market> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new HttpError(404, "No such market.");
  const [m] = await db.select().from(markets).where(eq(markets.id, id));
  if (!m) throw new HttpError(404, "No such market.");
  return m;
}

/** Circle markets are for members, unless the creator shared the link: then anyone may bet (never read the chat). */
async function requireAccess(db: Db, user: User, m: Market) {
  if (m.circleId && !m.shareId && !(await isMember(db, user.id, m.circleId))) throw new HttpError(403, "This market belongs to a circle you're not in.");
}

export function view(m: Market) {
  return {
    id: m.id,
    creatorId: m.creatorId,
    shared: !!m.shareId,
    circleId: m.circleId,
    question: m.question,
    kind: m.kind,
    ruleText: m.ruleText,
    sourceMode: m.sourceMode,
    closeAt: m.closeAt.toISOString(),
    status: m.status,
    liquidity: m.liquidity.toString(),
    p0Bps: m.p0Bps,
    createdTx: m.createdTx,
  };
}

const opening = new Map<string, Promise<{ m: Market; fresh: boolean }>>();

/**
 * Two taps on Create share one opening (AC13), and a failed one leaves the draft as it was. The database is never held while the chain works: that
 * used to freeze everyone else for seconds.
 */
function openOnce(db: Db, chain: MarketsChain, id: string, now: Date) {
  const going = opening.get(id);
  if (going) return going.then(({ m }) => ({ m, fresh: false }));
  const p = (async () => {
    await editing.get(id)?.catch(() => {}); // an edit that got in first is what opens
    const m = await loadMarket(db, id);
    if (m.status !== "draft") return { m, fresh: false };
    if (m.closeAt.getTime() <= now.getTime()) throw new HttpError(409, "Kickoff has passed, so this market can't open.");
    const hash = await chain
      .createMarket({ onchainId: m.onchainId, closeTs: Math.floor(m.closeAt.getTime() / 1000), liquidity: m.liquidity, p0Bps: m.p0Bps, metaHash: m.metaHash }, true)
      .catch((e) => {
        // An earlier try did land, its answer lost. The indexer fills in the transaction.
        if (e instanceof ContractCallError && e.code === ContractError.MarketExists) return m.createdTx;
        console.error(`couldn't open market ${id}`, e);
        throw new HttpError(502, "Couldn't open the market on Stellar. Try again in a moment.");
      });
    const [updated] = await db.update(markets).set({ status: "open", createdTx: hash }).where(and(eq(markets.id, id), eq(markets.status, "draft"))).returning();
    return { m: updated ?? (await loadMarket(db, id)), fresh: true };
  })().finally(() => opening.delete(id));
  opening.set(id, p);
  return p;
}

export async function openMarket(db: Db, chain: MarketsChain, hub: Hub, user: User, id: string, now: Date) {
  const m0 = await loadMarket(db, id);
  await requireAccess(db, user, m0);
  const opened = await openOnce(db, chain, id, now);
  if (opened.fresh) {
    hub.publish(opened.m.circleId ? `circle:${opened.m.circleId}` : "global", { type: "market", data: view(opened.m) });
  }
  return view(opened.m);
}

/**
 * Everything a market card shows, from the database the indexer keeps: live odds (the last bet's
 * price, or the opening price), the pot, who's in, and the viewer's own position with its locked
 * payout ("You: NO $10.00 · pays $26.32").
 */
export async function card(db: Db, m: Market, viewerId: string) {
  const rows = await db
    .select({ userId: bets.userId, handle: users.handle, side: bets.side, amount: bets.amount, shares: bets.shares, yesBpsAfter: bets.yesBpsAfter, at: bets.createdAt })
    .from(bets)
    .innerJoin(users, eq(users.id, bets.userId))
    .where(eq(bets.marketId, m.id))
    .orderBy(bets.createdAt);
  const pot = rows.reduce((s, r) => s + r.amount, 0n);
  const totals = new Map<string, { handle: string; side: Side; amount: bigint }>();
  for (const r of rows) {
    const k = `${r.userId}:${r.side}`;
    const cur = totals.get(k);
    totals.set(k, { handle: r.handle, side: r.side, amount: (cur?.amount ?? 0n) + r.amount });
  }
  const whoIsIn = [...totals.values()].sort((a, b) => (b.amount > a.amount ? 1 : b.amount < a.amount ? -1 : a.handle.localeCompare(b.handle)));
  const side = (s: Side) => {
    const mine = rows.filter((r) => r.userId === viewerId && r.side === s);
    return { paidIn: mine.reduce((t, r) => t + r.amount, 0n).toString(), payout: mine.reduce((t, r) => t + r.shares, 0n).toString() };
  };
  const fx = (m.subject as { fixture?: { key?: string; league?: string } })?.fixture;
  const ss = (m.subject as { season?: { league?: string; label?: string } })?.season;
  const extra = m.subject as { replay?: boolean; peek?: string };
  const settled = m.status === "void" || m.status.startsWith("resolved");
  // Nobody is signed in on a public share link, so there is no payout of theirs to look up.
  const [paid] = settled && viewerId ? await db.select().from(payouts).where(and(eq(payouts.marketId, m.id), eq(payouts.userId, viewerId), gt(payouts.amount, 0n))) : [];
  const [homeKey, awayKey] = fx?.key?.split("|") ?? [];
  return {
    ...view(m),
    // Which match, for Matchday groups and card sub-lines.
    match: homeKey && awayKey ? { home: teamName(homeKey), away: teamName(awayKey), league: leagueFor(fx?.league ?? "")?.name ?? "" } : undefined,
    // Season-long markets: which competition and season, for the card sub-line.
    season: ss?.league ? { league: leagueFor(ss.league)?.name ?? "", label: ss.label ?? "" } : undefined,
    art: artFor(m.subject as MarketSubject),
    // Settled: the final score, and the viewer's own payout once it has landed.
    result: settled ? { score: (m.evidence as { score?: string } | null)?.score, paid: paid && { amount: paid.amount.toString(), link: `${EXPLORER}${paid.txHash}` } } : undefined,
    replay: extra.replay ? { peek: extra.peek } : undefined,
    yesBps: rows.length ? rows[rows.length - 1].yesBpsAfter : m.p0Bps,
    pot: pot.toString(),
    whoIsIn: whoIsIn.map((w) => ({ handle: w.handle, side: w.side, amount: w.amount.toString() })),
    betCount: rows.length,
    recentBets: rows.slice(-3).map((r) => ({ handle: r.handle, side: r.side, amount: r.amount.toString(), at: r.at.toISOString() })),
    mine: { yes: side("yes"), no: side("no") },
  };
}

/** A circle's markets for its chat and list, newest first (drafts, live and settled). */
export async function circleMarkets(db: Db, user: User, circleId: string) {
  if (!(await isMember(db, user.id, circleId))) throw new HttpError(403, "You're not in this circle.");
  const ms = await db.select().from(markets).where(eq(markets.circleId, circleId)).orderBy(desc(markets.createdAt)).limit(50);
  return Promise.all(ms.map((m) => card(db, m, user.id)));
}

export async function marketDetail(db: Db, user: User, id: string) {
  const m = await loadMarket(db, id);
  await requireAccess(db, user, m);
  return card(db, m, user.id);
}

/** Public Matchday markets: open ones first, then those settled in the last day. */
export async function matchdayMarkets(db: Db, user: User, now: Date) {
  const since = new Date(now.getTime() - DAY_MS);
  const ms = await db
    .select()
    .from(markets)
    .where(and(isNull(markets.circleId), sql`${markets.status} <> 'draft'`, sql`(${markets.status} = 'open' or ${markets.closeAt} >= ${since})`))
    .orderBy(markets.closeAt)
    .limit(60);
  return Promise.all(ms.map((m) => card(db, m, user.id)));
}

/** Every market the user has a position in, newest first. */
export async function myBets(db: Db, user: User) {
  const ids = (await db.selectDistinct({ id: bets.marketId }).from(bets).where(eq(bets.userId, user.id))).map((r) => r.id);
  if (!ids.length) return [];
  const ms = await db.select().from(markets).where(inArray(markets.id, ids)).orderBy(desc(markets.closeAt));
  return Promise.all(ms.map((m) => card(db, m, user.id)));
}

/** What the user can still bet today under their daily limit. */
export async function leftToday(db: Db, user: User, now: Date): Promise<bigint> {
  const spent = await spentToday(db, user.id, now);
  return user.dailyLimit > spent ? user.dailyLimit - spent : 0n;
}

/** "Not now" on a draft card: BanterAI drops the conversation. The draft stays, unopened. */
export async function dismissDraft(db: Db, user: User, id: string) {
  const m = await loadMarket(db, id);
  if (!m.circleId || !(await isMember(db, user.id, m.circleId))) throw new HttpError(403, "This market belongs to a circle you're not in.");
  await db.delete(agentState).where(and(eq(agentState.circleId, m.circleId), eq(agentState.marketId, id)));
}

export async function quoteMarket(db: Db, chain: MarketsChain, user: User, id: string, side: string, amountRaw: string) {
  const m = await loadMarket(db, id);
  await requireAccess(db, user, m);
  const s = parseSide(side);
  const amount = parseAmount(amountRaw);
  const [shares, price] = await Promise.all([chain.quote(m.onchainId, s, amount), chain.priceBps(m.onchainId)]);
  return { shares: shares.toString(), payout: shares.toString(), yesBps: price.yes, noBps: price.no };
}

function parseSide(s: unknown): Side {
  if (s !== "yes" && s !== "no") throw new HttpError(400, "Pick YES or NO.");
  return s;
}

function parseAmount(raw: unknown): bigint {
  if (typeof raw !== "string" || !STROOPS.test(raw)) throw new HttpError(400, "Enter an amount in dollars and cents.");
  return BigInt(raw);
}

/** Money committed today: bets and withdrawals being submitted or done in the last 24 hours. */
export async function spentToday(db: Db, userId: string, now: Date): Promise<bigint> {
  const since = new Date(now.getTime() - DAY_MS);
  const [b] = await db
    .select({ total: sql<string>`coalesce(sum(${betSubmissions.amount}), 0)` })
    .from(betSubmissions)
    .where(and(eq(betSubmissions.userId, userId), inArray(betSubmissions.status, ["submitting", "done"]), gte(betSubmissions.createdAt, since)));
  const [w] = await db
    .select({ total: sql<string>`coalesce(sum(${withdrawals.amount}), 0)` })
    .from(withdrawals)
    .where(and(eq(withdrawals.userId, userId), inArray(withdrawals.status, ["submitting", "done"]), gte(withdrawals.createdAt, since)));
  return BigInt(b.total) + BigInt(w.total);
}

function checkOpen(m: Market, now: Date) {
  if (m.status !== "open") throw new HttpError(409, "This market isn't open.");
  if (now.getTime() >= m.closeAt.getTime()) throw new HttpError(409, "This market closed at kickoff.");
}

async function checkLimits(db: Db, user: User, amount: bigint, now: Date) {
  if (amount > user.perBetLimit) throw new HttpError(400, `Your limit is ${usd(user.perBetLimit)} per position.`);
  await checkDailyLimit(db, user, amount, now);
}

/** The daily limit covers bets and withdrawals together. */
export async function checkDailyLimit(db: Db, user: User, amount: bigint, now: Date) {
  const spent = await spentToday(db, user.id, now);
  if (spent + amount > user.dailyLimit) {
    const left = user.dailyLimit > spent ? user.dailyLimit - spent : 0n;
    throw new HttpError(400, `That would pass your ${usd(user.dailyLimit)} daily limit. ${usd(left)} left today.`);
  }
}

export async function prepareBet(db: Db, chain: MarketsChain, user: User, body: { marketId: unknown; side: unknown; amount: unknown }, now: Date) {
  const m = await loadMarket(db, String(body.marketId));
  await requireAccess(db, user, m);
  checkOpen(m, now);
  const side = parseSide(body.side);
  const amount = parseAmount(body.amount);
  await checkLimits(db, user, amount, now);
  const [balance, quotedShares] = await Promise.all([chain.balanceOf(user.accountAddress), chain.quote(m.onchainId, side, amount)]);
  if (amount > balance) throw new HttpError(400, `You have ${usd(balance)}. Pick that or less.`);
  const minShares = (quotedShares * 95n) / 100n; // spec D8: up to 5% drift passes silently
  const prepared = await chain.prepareBuy({ buyer: user.accountAddress, onchainId: m.onchainId, side, amount, minShares }).catch(async (e) => {
    throw await explainBet(db, chain, { marketId: m.id, side, amount }, e);
  });
  await db.insert(betSubmissions).values({
    userId: user.id,
    marketId: m.id,
    side,
    amount,
    quotedShares,
    invocationHash: invocationHash(prepared.invocation),
    createdAt: now,
  });
  // A gentle check before signing when one bet is over half the balance; never a block.
  const warning = amount * 2n > balance ? RISKY_BET : undefined;
  return { ...prepared, quotedShares: quotedShares.toString(), minShares: minShares.toString(), ...(warning ? { warning } : {}) };
}

const answer = (s: Settled) => ({ id: s.id, hash: s.hash, shares: s.shares?.toString() ?? null });

/** Wait for one of the user's bets to confirm, or fail with the reason. No shares: still checking. */
export async function betResult(db: Db, user: User, id: string) {
  return answer(await betLedger.result(db, user.id, id));
}

/** Send a signed bet. Answers as soon as the network accepts it; betResult has the locked payout. */
export async function submitBet(db: Db, chain: MarketsChain, user: User, body: { signedAuth: unknown; invocation: unknown }, now: Date, ip?: string) {
  const s = await betLedger.submit(db, user.id, body, {
    check: async (tx, fresh, bet) => {
      checkOpen(await loadMarket(tx, bet.marketId), now);
      await checkLimits(tx, fresh, bet.amount, now); // again: another bet may have gone in since prepare
    },
    send: (_bet, signedAuth, invocation, hooks) => chain.submitBuy(signedAuth, invocation, { userId: user.id, account: user.accountAddress, ip }, hooks),
    explain: (bet, e) => explainBet(db, chain, bet, e),
  });
  return answer(s);
}

/** Why a bet that certainly didn't happen didn't happen. */
async function explainBet(db: Db, chain: MarketsChain, bet: { marketId: string; side: Side; amount: bigint }, e: unknown): Promise<HttpError> {
  if (e instanceof HttpError) return e;
  if (e instanceof ContractCallError && e.code === ContractError.Slippage) {
    const newQuote = await chain.quote((await loadMarket(db, bet.marketId)).onchainId, bet.side, bet.amount);
    return new HttpError(409, `The price moved. Now ${usd(newQuote)}. Still want it?`, { code: "odds_moved", newQuote: newQuote.toString() });
  }
  if (e instanceof ContractCallError && e.code === ContractError.Closed) return new HttpError(409, "This market closed at kickoff.");
  if (e instanceof SponsorRefused) return refused(e);
  // Users get a calm message; operators need the cause.
  console.error("bet submit failed", e);
  return new HttpError(502, "The network didn't take it. Nothing was charged; try again.");
}

/** Our own refusal to pay for a call, in the user's words. */
export const refused = (e: SponsorRefused) =>
  e.retryInMs === undefined
    ? new HttpError(400, "That signature doesn't match your account. Nothing was charged; try again.")
    : new HttpError(429, `That's a lot of activity in an hour. Try again in ${Math.max(1, Math.ceil(e.retryInMs / 60_000))} min. Nothing was charged.`);

/** How one bet turned out, for the ledger: a loss should say so, not just go quiet. */
const betState = (status: Market["status"], side: Side) => (status === "void" ? "refunded" : status.startsWith("resolved") ? (status === `resolved_${side}` ? "won" : "lost") : "open") as "open" | "won" | "lost" | "refunded";

/** The user's money moves, newest first, each with its Stellar Expert link. */
export async function ledger(db: Db, user: User, before?: string) {
  const cutoff = before && !Number.isNaN(Date.parse(before)) ? new Date(before) : new Date("9999-01-01");
  const [betRows, payoutRows, grants, outs] = await Promise.all([
    db
      .select({ at: bets.createdAt, amount: bets.amount, side: bets.side, shares: bets.shares, tx: bets.txHash, question: markets.question, marketId: markets.id, status: markets.status })
      .from(bets)
      .innerJoin(markets, eq(markets.id, bets.marketId))
      .where(and(eq(bets.userId, user.id), lt(bets.createdAt, cutoff))),
    db
      .select({ at: payouts.createdAt, amount: payouts.amount, tx: payouts.txHash, question: markets.question, marketId: markets.id, status: markets.status })
      .from(payouts)
      .innerJoin(markets, eq(markets.id, payouts.marketId))
      .where(and(eq(payouts.userId, user.id), lt(payouts.createdAt, cutoff))),
    db.select().from(faucetGrants).where(and(eq(faucetGrants.userId, user.id), lt(faucetGrants.grantedAt, cutoff))),
    db.select().from(withdrawals).where(and(eq(withdrawals.userId, user.id), eq(withdrawals.status, "done"), lt(withdrawals.createdAt, cutoff))),
  ]);
  const rows = [
    ...betRows.map((b) => ({ kind: "bet" as const, at: b.at, amount: (-b.amount).toString(), detail: `${b.question} · ${b.side.toUpperCase()}`, payoutIfWin: b.shares.toString(), state: betState(b.status, b.side), marketId: b.marketId, tx: b.tx })),
    ...payoutRows
      .filter((p) => p.amount > 0n)
      .map((p) => ({ kind: p.status === "void" ? ("refund" as const) : ("payout" as const), at: p.at, amount: p.amount.toString(), detail: p.question, marketId: p.marketId, tx: p.tx })),
    ...grants.filter((g) => g.txHash).map((g) => ({ kind: "faucet" as const, at: g.grantedAt, amount: g.amount.toString(), detail: "Free test dollars", tx: g.txHash! })),
    ...outs.map((w) => ({ kind: "withdrawal" as const, at: w.createdAt, amount: (-w.amount).toString(), detail: `To ${w.toAddress.slice(0, 4)}…${w.toAddress.slice(-4)}`, tx: w.txHash! })),
  ]
    .sort((a, b) => b.at.getTime() - a.at.getTime())
    .slice(0, 50)
    .map((r) => ({ ...r, at: r.at.toISOString(), link: `${EXPLORER}${r.tx}` }));
  return { rows, nextCursor: rows.length === 50 ? rows[49].at : null };
}
