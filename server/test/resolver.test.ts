import { eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";

import { createDb, type Db } from "../src/db/client.js";
import { betSubmissions, bets, markets, users } from "../src/db/schema.js";
import { EspnProvider } from "../src/football/espn.js";
import { FplProvider } from "../src/football/fpl.js";
import { replayFetch } from "../src/football/replayProvider.js";
import type { Fixture, FootballProvider, MatchStats } from "../src/football/types.js";
import { evidenceFor } from "../src/resolver/evidence.js";
import { watchFixtures } from "../src/resolver/fixtureWatch.js";
import type { MarketSpec, MatchSubject as MarketSubject } from "../src/resolver/rules.js";
import { Resolver, type ResolverChain } from "../src/resolver/worker.js";

// Real recorded Premier League gameweeks 14 and 15 (20 matches), both sources.
const fetchJson = replayFetch("../fixtures/replay");
const espnReal = new EspnProvider(fetchJson, ["eng.1"]);
const fplReal = new FplProvider(fetchJson);
const RANGE = [new Date("2026-12-05T00:00:00Z"), new Date("2026-12-14T23:59:59Z")] as const;

const ADA = "CDLYDOUB36KJTKQ4E7YIZIIYQGJGVYD77FZAHC6BKCJPUV2SNS22BWKH";
const TUNDE = "CCQREETT7UHWERSX4ZXXTZH4T33ISL4V4TDULVD3UMXK4J4K5LXLZL2E";
const HOUSE = "GBE3MF3N3HYENPEAEBRYK3DXUQUAV6WIMSW6EQZNQWVZ64W6GV6U435D";
const MIN = 60_000;
const HOUR = 60 * MIN;

/** A provider that counts fixture lookups and can be made to report something else. */
function wrap(p: FootballProvider) {
  const w = {
    calls: 0,
    fixture: undefined as ((f: Fixture) => Fixture | null) | undefined,
    stats: undefined as ((m: MatchStats) => MatchStats | null) | undefined,
    fail: false,
  };
  const provider: FootballProvider = {
    id: p.id,
    leagues: p.leagues,
    getFixtures: (a, b) => p.getFixtures(a, b),
    getLineups: (id) => p.getLineups(id),
    getPlayerStats: (id) => p.getPlayerStats(id),
    async getFixture(id) {
      w.calls++;
      if (w.fail) throw new Error("provider down");
      const f = await p.getFixture(id);
      return f && w.fixture ? w.fixture(f) : f;
    },
    async getMatchStats(id) {
      const m = await p.getMatchStats(id);
      return m && w.stats ? w.stats(m) : m;
    },
  };
  return Object.assign(w, { provider });
}

function fakeChain() {
  const calls = {
    order: [] as string[],
    resolve: [] as { id: string; outcome: string; hash: string }[],
    payout: [] as { id: string; users: string[] }[],
    setClose: [] as { id: string; ts: number }[],
  };
  let resolveError: Error | undefined;
  let payoutError: Error | undefined;
  const chain: ResolverChain = {
    async resolve(id, outcome, hash) {
      calls.order.push("resolve");
      if (resolveError) throw resolveError;
      calls.resolve.push({ id: id.toString("hex"), outcome, hash: hash.toString("hex") });
      return `tx-resolve-${calls.resolve.length}`;
    },
    async payout(id, list) {
      calls.order.push("payout");
      if (payoutError) throw payoutError;
      calls.payout.push({ id: id.toString("hex"), users: list });
      return `tx-pay-${calls.payout.length}`;
    },
    async setClose(id, ts) {
      calls.order.push("setClose");
      calls.setClose.push({ id: id.toString("hex"), ts });
      return `tx-close-${calls.setClose.length}`;
    },
  };
  return { chain, calls, failResolve: (e?: Error) => (resolveError = e), failPayout: (e?: Error) => (payoutError = e) };
}

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

let pairs: { espn: Fixture; fpl: Fixture }[] | undefined;
async function recordedMatches() {
  if (!pairs) {
    const e = await espnReal.getFixtures(...RANGE);
    const f = await fplReal.getFixtures(...RANGE);
    pairs = e.map((x) => ({ espn: x, fpl: f.find((y) => y.key === x.key)! }));
  }
  return pairs;
}
async function pair(prefix: string) {
  const p = (await recordedMatches()).find((x) => x.espn.key.startsWith(prefix));
  if (!p) throw new Error(`no recorded match ${prefix}`);
  return p;
}

async function setup() {
  const made = await createDb({ memory: true });
  close = made.close;
  const db = made.db;
  const [ada] = await db.insert(users).values({ handle: "ada", accountAddress: ADA, signerKind: "passkey" }).returning();
  const [tunde] = await db.insert(users).values({ handle: "tunde", accountAddress: TUNDE, signerKind: "passkey" }).returning();
  const espn = wrap(espnReal);
  const fpl = wrap(fplReal);
  const chain = fakeChain();
  const clock = { now: new Date("2026-12-01T00:00:00Z") };
  const deps = { db, chain: chain.chain, providers: { espn: espn.provider, fpl: fpl.provider }, houseAddress: HOUSE, now: () => clock.now };
  const resolver = new Resolver(deps);
  return { db, ada, tunde, espn, fpl, chain, clock, deps, resolver };
}

async function addMarket(db: Db, p: { espn: Fixture; fpl?: Fixture }, spec: MarketSpec, opts: { closeAt?: Date; kickoff?: Date } = {}) {
  const kickoff = opts.kickoff ?? p.espn.kickoffUtc;
  const subject: MarketSubject = {
    fixture: {
      key: p.espn.key,
      league: p.espn.league,
      providerIds: { espn: p.espn.providerIds.espn, ...(p.fpl ? { fpl: p.fpl.providerIds.fpl } : {}) },
      kickoffUtc: kickoff.toISOString(),
    },
    spec,
  };
  const [m] = await db
    .insert(markets)
    .values({
      onchainId: randomBytes(32),
      question: `${spec.kind} on ${p.espn.key}`,
      kind: spec.kind,
      subject,
      ruleText: "rule",
      sourceMode: "dual",
      closeAt: opts.closeAt ?? kickoff,
      status: "open",
      liquidity: 10_000_000_000n,
      p0Bps: 5000,
      metaHash: randomBytes(32),
    })
    .returning();
  return m;
}

async function addBet(db: Db, marketId: string, userId: string) {
  await db.insert(bets).values({ marketId, userId, side: "yes", amount: 100_000_000n, shares: 190_000_000n, yesBpsAfter: 5100, txHash: randomBytes(16).toString("hex") });
}

const reload = async (db: Db, id: string) => (await db.select().from(markets).where(eq(markets.id, id)))[0];
const after = (d: Date, ms: number) => new Date(d.getTime() + ms);

describe("resolution", () => {
  it("agreeing_sources_resolve_and_pay", async () => {
    const t = await setup();
    const all = await recordedMatches();
    expect(all).toHaveLength(20); // AC10: at least 20 recorded matches
    const made = [];
    for (const p of all) {
      const m = await addMarket(t.db, p, { kind: "team_win", teamKey: p.espn.home.key });
      await addBet(t.db, m.id, t.ada.id);
      const s = p.espn.score90!;
      made.push({ m, expected: s.home > s.away ? "yes" : "no" });
    }
    t.clock.now = after(new Date(Math.max(...all.map((p) => p.espn.kickoffUtc.getTime()))), 4 * HOUR);
    await t.resolver.tick();

    expect(t.chain.calls.resolve).toHaveLength(20);
    for (const { m, expected } of made) {
      const id = m.onchainId.toString("hex");
      expect(t.chain.calls.resolve.find((r) => r.id === id)?.outcome).toBe(expected);
      const pay = t.chain.calls.payout.filter((x) => x.id === id).flatMap((x) => x.users);
      expect(new Set(pay)).toEqual(new Set([ADA, HOUSE]));
      const row = await reload(t.db, m.id);
      expect(row.evidence).toMatchObject({ outcome: expected });
      expect(row.paidOutAt).not.toBeNull();
    }
    // Both sources were read for every market.
    expect(t.espn.calls).toBe(20);
    expect(t.fpl.calls).toBe(20);

    // A second pass does nothing: resolved and paid markets are left alone.
    await t.resolver.tick();
    expect(t.chain.calls.resolve).toHaveLength(20);
    expect(t.chain.calls.payout).toHaveLength(20);
  });

  it("waits_until_105_minutes_after_kickoff", async () => {
    const t = await setup();
    const p = await pair("arsenal|bournemouth|");
    await addMarket(t.db, p, { kind: "team_win", teamKey: "arsenal" });
    t.clock.now = after(p.espn.kickoffUtc, 104 * MIN);
    await t.resolver.tick();
    expect(t.espn.calls).toBe(0);
    t.clock.now = after(p.espn.kickoffUtc, 105 * MIN);
    await t.resolver.tick();
    expect(t.chain.calls.resolve.map((r) => r.outcome)).toEqual(["yes"]);
  });

  it("disagreement_retries_every_15_min", async () => {
    const t = await setup();
    const p = await pair("arsenal|bournemouth|");
    await addMarket(t.db, p, { kind: "team_win", teamKey: "arsenal" });
    t.fpl.fixture = (f) => ({ ...f, score90: { home: 1, away: 1 } }); // FPL says a draw: NO
    t.clock.now = after(p.espn.kickoffUtc, 2 * HOUR);
    await t.resolver.tick();
    expect(t.chain.calls.resolve).toHaveLength(0);
    expect(t.fpl.calls).toBe(1);

    t.clock.now = after(t.clock.now, 5 * MIN);
    await t.resolver.tick();
    expect(t.fpl.calls).toBe(1); // too soon to ask again

    t.clock.now = after(t.clock.now, 10 * MIN);
    await t.resolver.tick();
    expect(t.fpl.calls).toBe(2);
    expect(t.chain.calls.resolve).toHaveLength(0);

    t.fpl.fixture = undefined; // FPL corrects itself
    t.clock.now = after(t.clock.now, 15 * MIN);
    await t.resolver.tick();
    expect(t.chain.calls.resolve.map((r) => r.outcome)).toEqual(["yes"]);
  });

  it("three_disagreement_cases_end_in_retry", async () => {
    const t = await setup();
    const ars = await pair("arsenal|bournemouth|");
    const che = await pair("chelsea|liverpool|");
    const hul = await pair("hull-city|tottenham-hotspur|");
    // The matches are days apart: time all three markets from the latest kickoff so none
    // reaches 72 hours. The match data itself is unchanged.
    const kickoff = new Date(Math.max(...[ars, che, hul].map((x) => x.espn.kickoffUtc.getTime())));
    const at = { kickoff, closeAt: kickoff };
    // 1. The sources disagree on the score.
    await addMarket(t.db, ars, { kind: "draw" }, at);
    // 2. The sources disagree on a player's goals.
    await addMarket(t.db, che, { kind: "player_stat", player: { name: "Bradley Barcola", teamKey: "liverpool" }, stat: "red", op: "gte", n: 1 }, at);
    // 3. One source has no data yet.
    await addMarket(t.db, hul, { kind: "clean_sheet", teamKey: "hull-city" }, at);
    t.fpl.fixture = (f) => (f.key === ars.espn.key ? { ...f, score90: { home: 2, away: 2 } } : f);
    t.fpl.stats = (m) => {
      if (m.players.some((x) => x.name === "Bradley Barcola")) return { ...m, players: m.players.map((x) => (x.name === "Bradley Barcola" ? { ...x, red: 0 } : x)) };
      if (m.teams.some((x) => x.teamKey === "hull-city")) return null;
      return m;
    };
    t.clock.now = after(kickoff, 2 * HOUR);
    await t.resolver.tick();
    expect(t.chain.calls.resolve).toHaveLength(0);
    const before = t.fpl.calls;
    expect(before).toBe(3);
    t.clock.now = after(t.clock.now, 15 * MIN);
    await t.resolver.tick();
    expect(t.fpl.calls).toBe(6); // all three asked again
    expect(t.chain.calls.resolve).toHaveLength(0);
  });

  it("no_agreement_by_72h_voids", async () => {
    const t = await setup();
    const p = await pair("arsenal|bournemouth|");
    const m = await addMarket(t.db, p, { kind: "team_win", teamKey: "arsenal" });
    await addBet(t.db, m.id, t.ada.id);
    t.fpl.fixture = (f) => ({ ...f, score90: { home: 0, away: 1 } });
    t.clock.now = after(p.espn.kickoffUtc, 72 * HOUR - MIN);
    await t.resolver.tick();
    expect(t.chain.calls.resolve).toHaveLength(0);
    t.clock.now = after(p.espn.kickoffUtc, 72 * HOUR);
    await t.resolver.tick();
    expect(t.chain.calls.resolve.map((r) => r.outcome)).toEqual(["void"]);
    expect(new Set(t.chain.calls.payout.flatMap((x) => x.users))).toEqual(new Set([ADA, HOUSE]));
  });

  it("single_source_waits_2h", async () => {
    const t = await setup();
    const p = await pair("bournemouth|hull-city|");
    // Corners come from ESPN alone (13 for Bournemouth).
    await addMarket(t.db, p, { kind: "team_stat", teamKey: "bournemouth", stat: "corners", op: "gte", n: 10 });
    t.clock.now = after(p.espn.kickoffUtc, 105 * MIN);
    await t.resolver.tick();
    t.clock.now = after(p.espn.kickoffUtc, 224 * MIN);
    await t.resolver.tick();
    expect(t.chain.calls.resolve).toHaveLength(0); // full time (105 min) + 2 h not reached
    t.clock.now = after(p.espn.kickoffUtc, 225 * MIN);
    await t.resolver.tick();
    expect(t.chain.calls.resolve.map((r) => r.outcome)).toEqual(["yes"]);
    expect(t.fpl.calls).toBe(0); // FPL doesn't carry corners, so it is never asked
  });

  it("provider_error_counts_as_no_answer", async () => {
    const t = await setup();
    const p = await pair("arsenal|bournemouth|");
    await addMarket(t.db, p, { kind: "team_win", teamKey: "arsenal" });
    t.fpl.fail = true;
    t.clock.now = after(p.espn.kickoffUtc, 2 * HOUR);
    await t.resolver.tick();
    expect(t.chain.calls.resolve).toHaveLength(0);
  });

  it("payout_includes_bets_the_indexer_has_not_seen_yet", async () => {
    const t = await setup();
    const p = await pair("arsenal|bournemouth|");
    const m = await addMarket(t.db, p, { kind: "team_win", teamKey: "arsenal" });
    await addBet(t.db, m.id, t.ada.id);
    // Tunde's bet went through on-chain but the indexer hasn't written it yet.
    await t.db.insert(betSubmissions).values({ userId: t.tunde.id, marketId: m.id, side: "no", amount: 1n, quotedShares: 1n, invocationHash: "x", status: "done", txHash: "abc", shares: 1n, createdAt: p.espn.kickoffUtc });
    t.clock.now = after(p.espn.kickoffUtc, 2 * HOUR);
    await t.resolver.tick();
    expect(new Set(t.chain.calls.payout.flatMap((x) => x.users))).toEqual(new Set([ADA, TUNDE, HOUSE]));
  });

  it("payout_goes_in_batches_of_20", async () => {
    const t = await setup();
    const p = await pair("arsenal|bournemouth|");
    const m = await addMarket(t.db, p, { kind: "team_win", teamKey: "arsenal" });
    for (let i = 0; i < 25; i++) {
      const addr = `C${String(i).padStart(55, "A")}`;
      const [u] = await t.db.insert(users).values({ handle: `u${i}`, accountAddress: addr, signerKind: "demo" }).returning();
      await addBet(t.db, m.id, u.id);
    }
    t.clock.now = after(p.espn.kickoffUtc, 2 * HOUR);
    await t.resolver.tick();
    expect(t.chain.calls.payout.map((x) => x.users.length)).toEqual([20, 6]); // 25 bettors + house
  });

  it("failed_resolve_is_retried_and_nothing_is_paid", async () => {
    const t = await setup();
    const p = await pair("arsenal|bournemouth|");
    const m = await addMarket(t.db, p, { kind: "team_win", teamKey: "arsenal" });
    t.chain.failResolve(new Error("tx not confirmed after 60 s"));
    t.clock.now = after(p.espn.kickoffUtc, 2 * HOUR);
    await t.resolver.tick();
    expect(t.chain.calls.payout).toHaveLength(0);
    expect((await reload(t.db, m.id)).evidence).toBeNull();
    t.chain.failResolve(undefined);
    t.clock.now = after(t.clock.now, 15 * MIN);
    await t.resolver.tick();
    expect(t.chain.calls.resolve.map((r) => r.outcome)).toEqual(["yes"]);
    expect(t.chain.calls.payout).toHaveLength(1);
  });

  it("failed_payout_is_retried_next_pass", async () => {
    const t = await setup();
    const p = await pair("arsenal|bournemouth|");
    const m = await addMarket(t.db, p, { kind: "team_win", teamKey: "arsenal" });
    await addBet(t.db, m.id, t.ada.id);
    t.chain.failPayout(new Error("tx not confirmed after 60 s"));
    t.clock.now = after(p.espn.kickoffUtc, 2 * HOUR);
    await t.resolver.tick();
    expect((await reload(t.db, m.id)).paidOutAt).toBeNull();
    t.chain.failPayout(undefined);
    await t.resolver.tick();
    expect(new Set(t.chain.calls.payout.flatMap((x) => x.users))).toEqual(new Set([ADA, HOUSE]));
    expect((await reload(t.db, m.id)).paidOutAt).not.toBeNull();
    expect(t.chain.calls.resolve).toHaveLength(1); // the result itself is not sent twice
  });

  it("already_resolved_on_chain_still_pays", async () => {
    // The resolve landed but the server stopped before saving it: the retry is refused with
    // AlreadyResolved (#12), and payouts still go out.
    const t = await setup();
    const p = await pair("arsenal|bournemouth|");
    const m = await addMarket(t.db, p, { kind: "team_win", teamKey: "arsenal" });
    await addBet(t.db, m.id, t.ada.id);
    t.chain.failResolve(new Error("simulation failed: HostError: Error(Contract, #12)"));
    t.clock.now = after(p.espn.kickoffUtc, 2 * HOUR);
    await t.resolver.tick();
    expect((await reload(t.db, m.id)).evidence).toMatchObject({ outcome: "yes" });
    expect(new Set(t.chain.calls.payout.flatMap((x) => x.users))).toEqual(new Set([ADA, HOUSE]));
  });
});

describe("evidence", () => {
  it("evidence_hash_is_stable_for_same_inputs", () => {
    const at = new Date("2026-12-13T19:00:00Z");
    const a = evidenceFor("yes", [{ source: "espn", providerId: "eng.1:1", outcome: "yes", responseSha256: "aa" }, { source: "fpl", providerId: "15:2", outcome: "yes", responseSha256: "bb" }], at);
    const b = evidenceFor("yes", [{ source: "fpl", providerId: "15:2", outcome: "yes", responseSha256: "bb" }, { source: "espn", providerId: "eng.1:1", outcome: "yes", responseSha256: "aa" }], at);
    expect(a.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(b.hash).toBe(a.hash);
    const later = evidenceFor("yes", [{ source: "espn", providerId: "eng.1:1", outcome: "yes", responseSha256: "aa" }, { source: "fpl", providerId: "15:2", outcome: "yes", responseSha256: "bb" }], new Date(at.getTime() + 1000));
    expect(later.hash).not.toBe(a.hash);
    const otherData = evidenceFor("yes", [{ source: "espn", providerId: "eng.1:1", outcome: "yes", responseSha256: "ab" }, { source: "fpl", providerId: "15:2", outcome: "yes", responseSha256: "bb" }], at);
    expect(otherData.hash).not.toBe(a.hash);
  });

  it("hash_sent_on_chain_matches_stored_evidence", async () => {
    const t = await setup();
    const p = await pair("arsenal|bournemouth|");
    const m = await addMarket(t.db, p, { kind: "team_win", teamKey: "arsenal" });
    t.clock.now = after(p.espn.kickoffUtc, 2 * HOUR);
    await t.resolver.tick();
    const ev = (await reload(t.db, m.id)).evidence as { hash: string; providers: unknown[] };
    expect(t.chain.calls.resolve[0].hash).toBe(ev.hash);
    expect(ev.providers).toHaveLength(2);
  });
});

describe("fixture watch", () => {
  it("kickoff_moved_earlier_updates_close_on_chain", async () => {
    const t = await setup();
    const p = await pair("arsenal|bournemouth|");
    // The market was made when kickoff was two hours later than it now is.
    const was = after(p.espn.kickoffUtc, 2 * HOUR);
    const m = await addMarket(t.db, p, { kind: "team_win", teamKey: "arsenal" }, { kickoff: was, closeAt: was });
    t.clock.now = after(p.espn.kickoffUtc, -24 * HOUR);
    await watchFixtures(t.deps);
    expect(t.chain.calls.setClose).toEqual([{ id: m.onchainId.toString("hex"), ts: p.espn.kickoffUtc.getTime() / 1000 }]);
    const row = await reload(t.db, m.id);
    expect(row.closeAt.getTime()).toBe(p.espn.kickoffUtc.getTime());
    expect((row.subject as MarketSubject).fixture.kickoffUtc).toBe(p.espn.kickoffUtc.toISOString());
    expect(t.chain.calls.resolve).toHaveLength(0);
  });

  it("kickoff_moved_later_keeps_close_and_waits_for_new_time", async () => {
    const t = await setup();
    const p = await pair("arsenal|bournemouth|");
    const was = after(p.espn.kickoffUtc, -2 * HOUR);
    const m = await addMarket(t.db, p, { kind: "team_win", teamKey: "arsenal" }, { kickoff: was, closeAt: was });
    t.clock.now = after(p.espn.kickoffUtc, -24 * HOUR);
    await watchFixtures(t.deps);
    expect(t.chain.calls.setClose).toHaveLength(0); // the contract only ever moves close earlier
    const row = await reload(t.db, m.id);
    expect(row.closeAt.getTime()).toBe(was.getTime());
    expect((row.subject as MarketSubject).fixture.kickoffUtc).toBe(p.espn.kickoffUtc.toISOString());
    // Resolution timing follows the real kickoff.
    t.clock.now = after(p.espn.kickoffUtc, 104 * MIN);
    await t.resolver.tick();
    expect(t.espn.calls).toBe(1); // only the watch's lookup
  });

  it("postponed_match_voids_and_refunds", async () => {
    const t = await setup();
    const p = await pair("arsenal|bournemouth|");
    const m = await addMarket(t.db, p, { kind: "team_win", teamKey: "arsenal" });
    await addBet(t.db, m.id, t.ada.id);
    t.espn.fixture = (f) => ({ ...f, status: "postponed", score90: undefined });
    t.clock.now = after(p.espn.kickoffUtc, -3 * HOUR);
    await watchFixtures(t.deps);
    // Close moves to just before now so the contract accepts the void before the old kickoff.
    expect(t.chain.calls.setClose).toEqual([{ id: m.onchainId.toString("hex"), ts: Math.floor(t.clock.now.getTime() / 1000) - 60 }]);
    expect(t.chain.calls.resolve.map((r) => r.outcome)).toEqual(["void"]);
    expect(t.chain.calls.order.slice(0, 2)).toEqual(["setClose", "resolve"]);
    await t.resolver.tick();
    expect(new Set(t.chain.calls.payout.flatMap((x) => x.users))).toEqual(new Set([ADA, HOUSE]));
    expect((await reload(t.db, m.id)).evidence).toMatchObject({ outcome: "void" });
  });

  it("closed_or_resolved_markets_are_not_watched", async () => {
    const t = await setup();
    const p = await pair("arsenal|bournemouth|");
    await addMarket(t.db, p, { kind: "team_win", teamKey: "arsenal" });
    t.clock.now = after(p.espn.kickoffUtc, MIN); // betting already closed at kickoff
    await watchFixtures(t.deps);
    expect(t.espn.calls).toBe(0);
  });
});
