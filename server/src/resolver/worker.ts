// The resolver: settles closed markets from the football sources and pays everyone out.
//
// - From kickoff + 105 minutes it asks every source that carries the market's stat, then again
//   every 15 minutes until it can settle.
// - Two sources: settle only when both give the same answer (none UNKNOWN).
// - One source: settle from it, but not before full time + 2 hours (kickoff + 225 minutes), so
//   late corrections land first.
// - No settled answer by kickoff + 72 hours: void, and everyone gets their money back.
// - Then pay every bettor and the house, 20 per transaction. The contract skips anyone already
//   paid, so a retry after a crash never pays twice.
import { and, eq, inArray, isNotNull, isNull, lte, or, sql } from "drizzle-orm";

import { ContractCallError, ContractError } from "../chain/errors.js";
import type { Db } from "../db/client.js";
import { betSubmissions, bets, markets, payouts, users } from "../db/schema.js";
import { isReplay } from "../markets/service.js";
import { sourcesFor, type SourceId } from "../football/leagues.js";
import type { Fixture, FootballProvider } from "../football/types.js";
import { canonicalJson, evidenceFor, sha256Hex, type Evidence, type Reading } from "./evidence.js";
import { checkSeasonMarket, type SeasonResolverSource } from "../season/resolve.js";
import { isAbsent, isSeasonSubject, settle, statFor, type MarketSubject, type MatchSubject } from "./rules.js";

const MIN = 60_000;
export const FIRST_CHECK_MS = 105 * MIN;
export const RETRY_MS = 15 * MIN;
export const SINGLE_SOURCE_MS = 225 * MIN;
export const VOID_AFTER_MS = 72 * 60 * MIN;
const BATCH = 20;

/** What the resolver needs from the chain. The real one wraps chain/markets.ts. */
export type ResolverChain = {
  resolve(onchainId: Buffer, outcome: "yes" | "no" | "void", evidenceHash: Buffer): Promise<string>;
  payout(onchainId: Buffer, addresses: string[]): Promise<string>;
  setClose(onchainId: Buffer, closeTs: number): Promise<string>;
};

export type ResolverDeps = {
  db: Db;
  chain: ResolverChain;
  providers: Partial<Record<SourceId, FootballProvider>>;
  houseAddress: string;
  /** League tables and Champions League results, for season-long markets. */
  season?: SeasonResolverSource;
  now: () => Date;
  log?: (msg: string, err?: unknown) => void;
};

type Market = typeof markets.$inferSelect;

const logOf = (d: ResolverDeps) => d.log ?? ((msg: string, err?: unknown) => console.error(msg, err ?? ""));

function contractCode(e: unknown): number | undefined {
  if (e instanceof ContractCallError) return e.code;
  return new ContractCallError(String((e as Error)?.message ?? e)).code;
}

/**
 * Put the result on-chain and keep its evidence. If the chain already has a result (the server
 * stopped after resolving but before saving), save the evidence anyway so payouts go out.
 */
export async function recordResolution(d: ResolverDeps, m: Market, ev: Evidence, score?: string): Promise<boolean> {
  let tx: string | null = null;
  let alreadyResolved = false;
  try {
    tx = await d.chain.resolve(m.onchainId, ev.outcome, Buffer.from(ev.hash, "hex"));
  } catch (e) {
    if (contractCode(e) !== ContractError.AlreadyResolved) {
      logOf(d)(`resolve failed for market ${m.id}; will retry`, e);
      return false;
    }
    alreadyResolved = true;
  }
  await d.db
    .update(markets)
    .set({ evidence: { ...ev, tx, ...(score ? { score } : {}), ...(alreadyResolved ? { alreadyResolved } : {}) } })
    .where(and(eq(markets.id, m.id), isNull(markets.evidence)));
  return true;
}

/** "Chelsea 2-0 Liverpool", once there is a final score. */
export const scoreLine = (f: Fixture) => (f.score90 ? `${f.home.name} ${f.score90.home}-${f.score90.away} ${f.away.name}` : undefined);

async function read(d: ResolverDeps, subject: MatchSubject, source: SourceId): Promise<Reading & { absent?: boolean; score?: string }> {
  const provider = d.providers[source];
  const providerId = subject.fixture.providerIds[source];
  if (!provider || !providerId) return { source, providerId: providerId ?? "", outcome: "unknown", responseSha256: "" };
  try {
    const fixture = await provider.getFixture(providerId);
    const data = fixture?.status === "finished" ? await provider.getMatchStats(providerId) : null;
    const outcome = fixture ? settle(subject.spec, fixture, data) : "unknown";
    return { source, providerId, outcome, responseSha256: sha256Hex(canonicalJson({ fixture, data })), score: fixture ? scoreLine(fixture) : undefined, absent: outcome === "unknown" && isAbsent(subject.spec, data) };
  } catch (e) {
    logOf(d)(`${source} lookup failed for ${providerId}`, e);
    return { source, providerId, outcome: "unknown", responseSha256: "" };
  }
}

/** Try to settle one market now. Returns quietly when it isn't time yet. */
async function resolveOne(d: ResolverDeps, m: Market, now: Date) {
  if (isSeasonSubject(m.subject as MarketSubject)) return; // settled by checkSeasonMarket
  const subject = m.subject as MatchSubject;
  const kickoff = Date.parse(subject.fixture.kickoffUtc);
  const sources = sourcesFor(subject.fixture.league, statFor(subject.spec));
  const t = now.getTime();
  const expired = t >= kickoff + VOID_AFTER_MS;
  const startAt = kickoff + (sources.length === 1 ? SINGLE_SOURCE_MS : FIRST_CHECK_MS);
  if (t < startAt && !expired) return;
  if (m.resolverCheckedAt && t - m.resolverCheckedAt.getTime() < RETRY_MS && !expired) return;

  const readings = await Promise.all(sources.map((s) => read(d, subject, s)));
  await d.db.update(markets).set({ resolverCheckedAt: now }).where(eq(markets.id, m.id));

  // A player left out of one source's line-up, while the other says they didn't play or start: NO.
  const first = readings.some((r) => r.outcome === "no") && readings.every((r) => r.outcome === "no" || r.absent) ? "no" : readings[0]?.outcome;
  let outcome: Evidence["outcome"] | undefined;
  if (first && first !== "unknown" && readings.every((r) => r.outcome === first || (first === "no" && r.absent))) outcome = first;
  else if (expired) outcome = "void";
  if (!outcome) {
    const answers = readings.map((r) => `${r.source}=${r.outcome}`).join(" ");
    if (readings.some((r) => r.outcome !== "unknown")) logOf(d)(`market ${m.id}: sources don't agree yet (${answers}); retrying in 15 minutes`);
    return;
  }
  await recordResolution(d, m, evidenceFor(outcome, readings, now), readings.find((r) => r.score)?.score);
}

/** Everyone holding a position: bettors the indexer has seen, bets still being written, and the house. */
async function holders(d: ResolverDeps, marketId: string): Promise<string[]> {
  const indexed = await d.db
    .selectDistinct({ a: users.accountAddress })
    .from(bets)
    .innerJoin(users, eq(users.id, bets.userId))
    .where(eq(bets.marketId, marketId));
  const submitted = await d.db
    .selectDistinct({ a: users.accountAddress })
    .from(betSubmissions)
    .innerJoin(users, eq(users.id, betSubmissions.userId))
    .where(and(eq(betSubmissions.marketId, marketId), inArray(betSubmissions.status, ["submitting", "done"])));
  return [...new Set([...indexed, ...submitted].map((r) => r.a).sort()), d.houseAddress].filter((a, i, all) => all.indexOf(a) === i);
}

export async function payOne(d: ResolverDeps, m: Market, now: Date) {
  const paid = new Set((await d.db.select({ a: payouts.address }).from(payouts).where(eq(payouts.marketId, m.id))).map((r) => r.a));
  const todo = (await holders(d, m.id)).filter((a) => !paid.has(a));
  for (let i = 0; i < todo.length; i += BATCH) {
    try {
      await d.chain.payout(m.onchainId, todo.slice(i, i + BATCH));
    } catch (e) {
      logOf(d)(`payout failed for market ${m.id}; will retry`, e);
      return;
    }
  }
  await d.db.update(markets).set({ paidOutAt: now }).where(eq(markets.id, m.id));
}

export class Resolver {
  private running = false;
  private timer?: NodeJS.Timeout;

  constructor(private d: ResolverDeps) {}

  /** One pass: settle what's due, then pay what's settled. */
  async tick() {
    if (this.running) return;
    this.running = true;
    try {
      const now = this.d.now();
      const due = await this.d.db
        .select()
        .from(markets)
        .where(and(inArray(markets.status, ["open", "closed"]), isNull(markets.evidence), lte(markets.closeAt, now), sql`not ${isReplay}`));
      for (const m of due) await resolveOne(this.d, m, now);

      // Season-long markets are checked while still open too: a clinched title settles early.
      const season = this.d.season;
      if (season) {
        const open = await this.d.db
          .select()
          .from(markets)
          .where(and(eq(markets.kind, "season"), inArray(markets.status, ["open", "closed"]), isNull(markets.evidence)));
        const sd = { db: this.d.db, season, setClose: (id: Buffer, ts: number) => this.d.chain.setClose(id, ts), record: (m: Market, ev: Evidence) => recordResolution(this.d, m, ev), log: logOf(this.d) };
        for (const m of open) await checkSeasonMarket(sd, m, now);
      }

      const settled = await this.d.db
        .select()
        .from(markets)
        .where(and(isNull(markets.paidOutAt), or(isNotNull(markets.evidence), inArray(markets.status, ["resolved_yes", "resolved_no", "void"]))));
      for (const m of settled) await payOne(this.d, m, now);
    } finally {
      this.running = false;
    }
  }

  start(everyMs = MIN) {
    this.timer = setInterval(() => this.tick().catch((e) => logOf(this.d)("resolver pass failed", e)), everyMs);
  }

  stop() {
    clearInterval(this.timer);
  }
}
