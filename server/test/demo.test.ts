import { eq, inArray, isNotNull } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";

import { createDb } from "../src/db/client.js";
import { bets, circleMembers, circles, markets, messages, users } from "../src/db/schema.js";
import { DemoBettors } from "../src/demo/bettors.js";
import { settleDueReplays, startReplay } from "../src/demo/replay.js";
import { EspnProvider } from "../src/football/espn.js";
import { replayFetch } from "../src/football/replayProvider.js";
import { watchFixtures } from "../src/resolver/fixtureWatch.js";
import { Resolver, type ResolverDeps } from "../src/resolver/worker.js";
import { DEMO_FRIENDS, joinDemo, prepareDemo, type DemoDeps } from "../src/demo/seed.js";
import { FakeChain } from "../src/e2e/fakeChain.js";
import { e2eFootball } from "../src/e2e/fixtures.js";
import { Hub } from "../src/stream/hub.js";

const USD = 10_000_000n;

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

async function setup() {
  const made = await createDb({ memory: true });
  close = made.close;
  const db = made.db;
  const hub = new Hub();
  const chain = new FakeChain(db, hub);
  const clock = { now: new Date() };
  const deps: DemoDeps = {
    db,
    hub,
    chain,
    accounts: chain.accounts(),
    resolver: chain.resolverChain(),
    houseAddress: "GBE3MF3N3HYENPEAEBRYK3DXUQUAV6WIMSW6EQZNQWVZ64W6GV6U435D",
    draft: e2eFootball(clock.now),
    replayDir: "../fixtures/replay",
    seed: "test-seed",
    now: () => clock.now,
  };
  await prepareDemo(deps); // the server does this at startup
  const [judge] = await db.insert(users).values({ handle: "judge", accountAddress: "CJUDGE", signerKind: "demo" }).returning();
  return { db, hub, chain, clock, deps, judge };
}

describe("judge demo kit", () => {
  it("demo_is_ready_before_anyone_taps_it", async () => {
    // Prepared at startup, so a judge's tap doesn't wait for wallets and markets on-chain.
    const t = await setup();
    const circleId = await prepareDemo(t.deps);
    expect((await t.db.select().from(markets).where(eq(markets.circleId, circleId))).filter((m) => m.status === "open")).toHaveLength(3);
    const before = (await t.db.select().from(markets)).length + (await t.db.select().from(users)).length;
    const joined = await joinDemo(t.deps, t.judge);
    expect(joined.circleId).toBe(circleId);
    // Nothing new made for the judge: no markets, no wallets.
    expect((await t.db.select().from(markets)).length + (await t.db.select().from(users)).length).toBe(before);
  });

  it("demo_users_and_circles_are_labeled_demo", async () => {
    const t = await setup();
    const { circleId } = await joinDemo(t.deps, t.judge);
    const [c] = await t.db.select().from(circles).where(eq(circles.id, circleId));
    expect(c.isDemo).toBe(true);
    const friends = await t.db.select().from(users).where(inArray(users.handle, DEMO_FRIENDS.map((f) => f.handle)));
    expect(friends).toHaveLength(5);
    expect(friends.every((f) => f.isDemo)).toBe(true);
    // The judge is a member, but not a demo friend.
    const members = await t.db.select().from(circleMembers).where(eq(circleMembers.circleId, circleId));
    expect(members.map((m) => m.userId)).toContain(t.judge.id);
    expect((await t.db.select().from(users).where(eq(users.id, t.judge.id)))[0].isDemo).toBe(false);
    // A circle with life in it: chat history and three live markets.
    expect((await t.db.select().from(messages).where(eq(messages.circleId, circleId))).length).toBeGreaterThanOrEqual(4);
    const open = await t.db.select().from(markets).where(eq(markets.circleId, circleId));
    expect(open.filter((m) => m.status === "open")).toHaveLength(3);
    // Each demo friend has test dollars to bet with.
    for (const f of friends) expect(await t.chain.balanceOf(f.accountAddress)).toBeGreaterThan(0n);
    // A second judge joins the same circle: nothing seeded twice.
    const [other] = await t.db.insert(users).values({ handle: "judge2", accountAddress: "CJUDGE2", signerKind: "demo" }).returning();
    expect((await joinDemo(t.deps, other)).circleId).toBe(circleId);
    expect((await t.db.select().from(markets).where(eq(markets.circleId, circleId))).filter((m) => m.status === "open")).toHaveLength(3);
  });

  it("demo_bettors_stop_when_no_session", async () => {
    const t = await setup();
    const { circleId } = await joinDemo(t.deps, t.judge);
    const bettors = new DemoBettors(t.deps);
    const friendBets = async () => {
      const ids = (await t.db.select({ id: users.id }).from(users).where(eq(users.isDemo, true))).map((u) => u.id);
      return t.db.select().from(bets).where(inArray(bets.userId, ids));
    };
    // Nobody watching: the friends stay quiet.
    await bettors.tick();
    expect(await friendBets()).toHaveLength(0);
    // A judge on the page: a few meaningful bets, spaced out (owner, 2026-12-21).
    const sub = t.hub.subscribe([`circle:${circleId}`], undefined, () => {});
    for (let i = 0; i < 12; i++) {
      t.clock.now = new Date(t.clock.now.getTime() + 60_000);
      await bettors.tick();
    }
    const placed = await friendBets();
    expect(placed.length).toBeGreaterThan(0);
    for (const b of placed) expect(b.amount >= 100n * USD && b.amount <= 400n * USD).toBe(true);
    const perMarket = new Map<string, number>();
    for (const b of placed) perMarket.set(b.marketId, (perMarket.get(b.marketId) ?? 0) + 1);
    for (const n of perMarket.values()) expect(n).toBeLessThanOrEqual(3);
    // The judge leaves: no more bets.
    sub.unsubscribe();
    const before = placed.length;
    t.clock.now = new Date(t.clock.now.getTime() + 600_000);
    await bettors.tick();
    expect(await friendBets()).toHaveLength(before);
  });

  it("friends_rarely_back_long_shots_and_no_bet_swings_the_price", async () => {
    const t = await setup();
    await t.db.delete(messages).where(isNotNull(messages.marketId));
    await t.db.delete(markets);
    t.deps.draft = { ...t.deps.draft, price: async () => 1000 }; // every demo market opens at 10%
    await prepareDemo(t.deps);
    const { circleId } = await joinDemo(t.deps, t.judge);
    t.hub.subscribe([`circle:${circleId}`], undefined, () => {});
    await new DemoBettors(t.deps, () => 0.5).tick(); // a coin that says "above 10%"
    const [b] = await t.db.select().from(bets);
    expect(b.side).toBe("no");
    // The largest bet anyone can place moves a 10% market by under 2 points.
    const [m] = await t.db.select().from(markets).where(eq(markets.status, "open"));
    const fresh = Buffer.alloc(32, 9);
    await t.chain.createMarket({ onchainId: fresh, liquidity: m.liquidity, p0Bps: 1000 });
    const shares = await t.chain.quote(fresh, "yes", 500n * USD);
    expect(Number(500n * USD) / Number(shares)).toBeLessThan(0.12); // average price paid per share
  });

  it("a_replay_always_has_a_winner_and_says_what_is_happening", async () => {
    const t = await setup();
    const { circleId } = await joinDemo(t.deps, t.judge);
    t.hub.subscribe([`circle:${circleId}`], undefined, () => {});
    const { marketId } = await startReplay(t.deps, t.judge);
    const bettors = new DemoBettors(t.deps, () => 0); // left to chance, both would pick YES
    await bettors.tick();
    await bettors.tick();
    await bettors.tick();
    const placed = await t.db.select().from(bets).where(eq(bets.marketId, marketId));
    expect(placed.map((b) => b.side).sort()).toEqual(["no", "yes"]);

    const [m] = await t.db.select().from(markets).where(eq(markets.id, marketId));
    t.clock.now = new Date(m.closeAt.getTime() + 1000);
    await settleDueReplays(t.deps);
    await settleDueReplays(t.deps); // a second pass repeats nothing
    const said = (await t.db.select().from(messages).where(eq(messages.circleId, circleId)).orderBy(messages.seq)).filter((x) => !x.authorId).map((x) => x.body);
    const story = said.slice(said.indexOf(m.question) + 1);
    expect(story).toHaveLength(3);
    expect(story[0]).toMatch(/already played on .*closes in \d+ seconds/);
    expect(story[1]).toMatch(/That market is closed/);
    expect(story[2]).toMatch(/It finished .+ \d+-\d+ .+\. Settled (YES|NO)\. Paid out: @\w+_demo \$\d/);
    expect(said.join(" ")).not.toMatch(/kickoff on|10 minutes/);
  });

  it("the_live_resolver_leaves_replays_alone", async () => {
    // A replay's match was played weeks ago, so to the live resolver it looks long overdue: it
    // used to void the market the second betting closed.
    const t = await setup();
    const { marketId } = await startReplay(t.deps, t.judge);
    const asked: string[] = [];
    const provider = { getFixture: async (id: string) => (asked.push(id), null), getMatchStats: async () => null, getFixtures: async () => [] };
    const rd: ResolverDeps = { db: t.db, chain: t.deps.resolver, providers: { espn: provider, fpl: provider } as never, houseAddress: t.deps.houseAddress, now: () => t.clock.now, log: () => {} };
    const [m] = await t.db.select().from(markets).where(eq(markets.id, marketId));
    await watchFixtures(rd);
    expect(asked).not.toContain((m.subject as { fixture: { providerIds: { espn: string } } }).fixture.providerIds.espn);
    t.clock.now = new Date(m.closeAt.getTime() + 1000);
    await new Resolver(rd).tick();
    expect((await t.db.select().from(markets).where(eq(markets.id, marketId)))[0].evidence).toBeNull();
    expect(await settleDueReplays(t.deps)).toBe(1);
  });

  it("a_replay_that_got_stuck_does_not_block_the_next_judge", async () => {
    const t = await setup();
    const { marketId } = await startReplay(t.deps, t.judge);
    // The server stopped while it was being opened.
    await t.db.update(markets).set({ status: "draft", createdAt: new Date(Date.now() - 3 * 60_000) }).where(eq(markets.id, marketId));
    expect((await startReplay(t.deps, t.judge)).marketId).not.toBe(marketId);
  });

  it("two_judges_tapping_together_get_one_replay", async () => {
    const t = await setup();
    const both = await Promise.allSettled([startReplay(t.deps, t.judge), startReplay(t.deps, t.judge)]);
    expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
  });

  it("a_replay_opens_at_the_price_from_before_that_match", async () => {
    // Chelsea were outsiders at home to Liverpool: +235, +285 and +105 without the margin is 28%.
    const t = await setup();
    const { marketId } = await startReplay(t.deps, t.judge);
    const [m] = await t.db.select().from(markets).where(eq(markets.id, marketId));
    expect(m.question).toMatch(/Will Chelsea beat Liverpool/);
    expect(m.p0Bps).toBeGreaterThan(2700);
    expect(m.p0Bps).toBeLessThan(2900);
  });

  it("every_recorded_match_has_its_real_price", async () => {
    const espn = new EspnProvider(replayFetch("../fixtures/replay"), ["eng.1"]);
    const all = (await espn.getFixtures(new Date("2026-12-05T00:00:00Z"), new Date("2026-12-14T23:59:59Z"))).filter((f) => f.status === "finished");
    const lines = await Promise.all(all.map((f) => espn.matchLine(f.providerIds.espn)));
    expect(all).toHaveLength(20);
    expect(all.filter((_, i) => !lines[i]).map((f) => f.key)).toEqual([]);
  });

  it("a_voided_replay_says_so", async () => {
    const t = await setup();
    const { circleId } = await joinDemo(t.deps, t.judge);
    const { marketId } = await startReplay(t.deps, t.judge);
    await t.db.update(markets).set({ status: "void", evidence: { outcome: "void" }, paidOutAt: t.clock.now }).where(eq(markets.id, marketId));
    await settleDueReplays(t.deps);
    const said = (await t.db.select().from(messages).where(eq(messages.circleId, circleId)).orderBy(messages.seq)).at(-1)!.body;
    expect(said).toMatch(/was voided. Everyone gets their money back/);
  });

  it("replay_settles_from_the_recorded_match_and_pays_out", async () => {
    const t = await setup();
    const { circleId } = await joinDemo(t.deps, t.judge);
    const { marketId } = await startReplay(t.deps, t.judge);
    const [m] = await t.db.select().from(markets).where(eq(markets.id, marketId));
    expect(m.circleId).toBe(circleId);
    expect(m.status).toBe("open");
    expect(m.question).toMatch(/^Historical replay:/);
    expect(m.closeAt.getTime() - t.clock.now.getTime()).toBeLessThanOrEqual(60_000); // a short betting window
    // One replay at a time per circle.
    await expect(startReplay(t.deps, t.judge)).rejects.toThrow(/already running/);
    // Before close nothing settles; after close it settles from the recorded data and pays out.
    expect(await settleDueReplays(t.deps)).toBe(0);
    t.clock.now = new Date(m.closeAt.getTime() + 1000);
    expect(await settleDueReplays(t.deps)).toBe(1);
    const [done] = await t.db.select().from(markets).where(eq(markets.id, marketId));
    expect(done.evidence).toMatchObject({ outcome: expect.stringMatching(/^(yes|no)$/) });
    expect(done.paidOutAt).not.toBeNull();
    expect(["resolved_yes", "resolved_no"]).toContain(done.status); // the chain's resolved event, as the indexer records it
  });
});
