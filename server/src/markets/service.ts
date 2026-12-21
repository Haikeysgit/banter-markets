// Markets: drafts become live on-chain markets; bets are checked, prepared for signing and
// submitted with sponsored fees. Bet rows themselves are written only by the indexer.
import { and, desc, eq, gte, inArray, isNull, lt, sql } from "drizzle-orm";
import { createHash, randomBytes } from "node:crypto";

import { HttpError } from "../accounts/service.js";
import { ContractCallError, ContractError } from "../chain/errors.js";
import { EXPLORER } from "../chain/network.js";
import { isMember } from "../circles/service.js";
import type { Db } from "../db/client.js";
import { agentState, betSubmissions, bets, faucetGrants, markets, payouts, users, withdrawals } from "../db/schema.js";
import { RISKY_BET } from "../agent/persona.js";
import { leagueFor } from "../football/leagues.js";
import { teamName } from "../football/names.js";
import type { Hub } from "../stream/hub.js";

export type Side = "yes" | "no";

/** What the chain must do for this service. The real one wraps chain/markets.ts. */
export type MarketsChain = {
  createMarket(m: { onchainId: Buffer; closeTs: number; liquidity: bigint; p0Bps: number; metaHash: Buffer }): Promise<string>;
  quote(onchainId: Buffer, side: Side, amount: bigint): Promise<bigint>;
  priceBps(onchainId: Buffer): Promise<{ yes: number; no: number }>;
  prepareBuy(p: { buyer: string; onchainId: Buffer; side: Side; amount: bigint; minShares: bigint }): Promise<{ authEntries: string[]; invocation: string; expirationLedger: number }>;
  submitBuy(signedAuth: string[], invocation: string, caller: { userId: string; ip?: string; system?: boolean }): Promise<{ hash: string; shares: bigint }>;
  balanceOf(address: string): Promise<bigint>;
  /** A sponsored test USD transfer for withdrawals, prepared for the user's signature. */
  prepareTransfer?(t: { from: string; to: string; amount: bigint }): Promise<{ authEntries: string[]; invocation: string; expirationLedger: number }>;
  submitTransfer?(signedAuth: string[], invocation: string, caller: { userId: string; ip?: string }): Promise<{ hash: string }>;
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

/** Rewrite a draft that hasn't been created yet (a follow-up edit). Returns undefined if it went live. */
export async function replaceDraft(db: Db, id: string, d: MarketDraft): Promise<Market | undefined> {
  const [m] = await db
    .update(markets)
    .set({ ...d, metaHash: metaHash(d) })
    .where(and(eq(markets.id, id), eq(markets.status, "draft")))
    .returning();
  return m;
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

/**
 * First caller opens the market on-chain; anyone racing it waits on the row lock and gets the
 * same open market (AC13). A failed chain call rolls back, leaving the draft as it was.
 */
export async function openMarket(db: Db, chain: MarketsChain, hub: Hub, user: User, id: string, now: Date) {
  const m0 = await loadMarket(db, id);
  await requireAccess(db, user, m0);
  const opened = await db.transaction(async (tx) => {
    const [m] = await tx.select().from(markets).where(eq(markets.id, id)).for("update");
    if (m.status !== "draft") return { m, fresh: false };
    if (m.closeAt.getTime() <= now.getTime()) throw new HttpError(409, "Kickoff has passed, so this market can't open.");
    const hash = await chain.createMarket({
      onchainId: m.onchainId,
      closeTs: Math.floor(m.closeAt.getTime() / 1000),
      liquidity: m.liquidity,
      p0Bps: m.p0Bps,
      metaHash: m.metaHash,
    });
    const [updated] = await tx.update(markets).set({ status: "open", createdTx: hash }).where(eq(markets.id, id)).returning();
    return { m: updated, fresh: true };
  });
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
  const [homeKey, awayKey] = fx?.key?.split("|") ?? [];
  return {
    ...view(m),
    // Which match, for Matchday groups and card sub-lines.
    match: homeKey && awayKey ? { home: teamName(homeKey), away: teamName(awayKey), league: leagueFor(fx?.league ?? "")?.name ?? "" } : undefined,
    // Season-long markets: which competition and season, for the card sub-line.
    season: ss?.league ? { league: leagueFor(ss.league)?.name ?? "", label: ss.label ?? "" } : undefined,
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
  if (m.status !== "open") throw new HttpError(409, "This market isn't open for bets.");
  if (now.getTime() >= m.closeAt.getTime()) throw new HttpError(409, "Betting closed at kickoff.");
}

async function checkLimits(db: Db, user: User, amount: bigint, now: Date) {
  if (amount > user.perBetLimit) throw new HttpError(400, `Your limit is ${usd(user.perBetLimit)} per bet.`);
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

const invHash = (inv: string) => createHash("sha256").update(inv).digest("hex");

export async function prepareBet(db: Db, chain: MarketsChain, user: User, body: { marketId: unknown; side: unknown; amount: unknown }, now: Date) {
  const m = await loadMarket(db, String(body.marketId));
  await requireAccess(db, user, m);
  checkOpen(m, now);
  const side = parseSide(body.side);
  const amount = parseAmount(body.amount);
  await checkLimits(db, user, amount, now);
  const balance = await chain.balanceOf(user.accountAddress);
  if (amount > balance) throw new HttpError(400, `You have ${usd(balance)}. Bet that or less.`);
  const quotedShares = await chain.quote(m.onchainId, side, amount);
  const minShares = (quotedShares * 95n) / 100n; // spec D8: up to 5% drift passes silently
  const prepared = await chain.prepareBuy({ buyer: user.accountAddress, onchainId: m.onchainId, side, amount, minShares });
  await db.insert(betSubmissions).values({
    userId: user.id,
    marketId: m.id,
    side,
    amount,
    quotedShares,
    invocationHash: invHash(prepared.invocation),
    createdAt: now,
  });
  // A gentle check before signing when one bet is over half the balance; never a block.
  const warning = amount * 2n > balance ? RISKY_BET : undefined;
  return { ...prepared, quotedShares: quotedShares.toString(), minShares: minShares.toString(), ...(warning ? { warning } : {}) };
}

async function waitForResult(db: Db, authKey: string) {
  for (let i = 0; i < 1400; i++) {
    const [s] = await db.select().from(betSubmissions).where(eq(betSubmissions.authKey, authKey));
    if (!s) break; // the first attempt failed and was released
    if (s.status === "done") return { hash: s.txHash!, shares: s.shares!.toString() };
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new HttpError(409, "That bet didn't go through. Try again.");
}

export async function submitBet(
  db: Db,
  chain: MarketsChain,
  user: User,
  body: { marketId: unknown; signedAuth: unknown; invocation: unknown },
  now: Date,
  ip?: string,
) {
  const signedAuth = body.signedAuth;
  const invocation = body.invocation;
  if (!Array.isArray(signedAuth) || !signedAuth.length || !signedAuth.every((a) => typeof a === "string") || typeof invocation !== "string") {
    throw new HttpError(400, "Signed bet is missing.");
  }
  const authKey = createHash("sha256").update(JSON.stringify(signedAuth)).update(invocation).digest("hex");

  // The same signature again: return the first result instead of paying twice.
  const [existing] = await db.select().from(betSubmissions).where(eq(betSubmissions.authKey, authKey));
  if (existing) return waitForResult(db, authKey);

  const [prepared] = await db
    .select()
    .from(betSubmissions)
    .where(and(eq(betSubmissions.userId, user.id), eq(betSubmissions.invocationHash, invHash(invocation)), eq(betSubmissions.status, "prepared")))
    .orderBy(desc(betSubmissions.createdAt))
    .limit(1);
  if (!prepared) throw new HttpError(400, "Prepare the bet first.");
  const m = await loadMarket(db, prepared.marketId);
  checkOpen(m, now);
  await checkLimits(db, user, prepared.amount, now); // again: another bet may have landed since prepare

  let claimed: { id: string }[];
  try {
    claimed = await db
      .update(betSubmissions)
      .set({ status: "submitting", authKey })
      .where(and(eq(betSubmissions.id, prepared.id), eq(betSubmissions.status, "prepared")))
      .returning({ id: betSubmissions.id });
  } catch {
    claimed = []; // another request claimed this signature first
  }
  if (!claimed.length) return waitForResult(db, authKey);

  try {
    const res = await chain.submitBuy(signedAuth as string[], invocation, { userId: user.id, ip });
    await db.update(betSubmissions).set({ status: "done", txHash: res.hash, shares: res.shares }).where(eq(betSubmissions.id, prepared.id));
    return { hash: res.hash, shares: res.shares.toString() };
  } catch (e) {
    // Nothing was charged: release the attempt so it neither counts toward the limit nor blocks a retry.
    await db.update(betSubmissions).set({ status: "prepared", authKey: null }).where(eq(betSubmissions.id, prepared.id));
    if (e instanceof ContractCallError && e.code === ContractError.Slippage) {
      const newQuote = await chain.quote(m.onchainId, prepared.side, prepared.amount);
      throw new HttpError(409, `Odds moved. Now ${usd(newQuote)}. Still bet?`, { code: "odds_moved", newQuote: newQuote.toString() });
    }
    if (e instanceof ContractCallError && e.code === ContractError.Closed) throw new HttpError(409, "Betting closed at kickoff.");
    if (e instanceof HttpError) throw e;
    // Users get a calm message; operators need the cause.
    console.error("bet submit failed", e);
    throw new HttpError(502, "The network didn't take the bet. Nothing was charged; try again.");
  }
}

/** The user's money moves, newest first, each with its Stellar Expert link. */
export async function ledger(db: Db, user: User, before?: string) {
  const cutoff = before && !Number.isNaN(Date.parse(before)) ? new Date(before) : new Date("9999-01-01");
  const [betRows, payoutRows, grants, outs] = await Promise.all([
    db
      .select({ at: bets.createdAt, amount: bets.amount, side: bets.side, shares: bets.shares, tx: bets.txHash, question: markets.question, marketId: markets.id })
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
    ...betRows.map((b) => ({ kind: "bet" as const, at: b.at, amount: (-b.amount).toString(), detail: `${b.question} · ${b.side.toUpperCase()}`, payoutIfWin: b.shares.toString(), marketId: b.marketId, tx: b.tx })),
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
