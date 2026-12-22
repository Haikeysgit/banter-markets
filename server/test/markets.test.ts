import { StrKey } from "@stellar/stellar-sdk";
import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

import { buildApp } from "../src/app.js";
import { ContractCallError } from "../src/chain/errors.js";
import { loadConfig } from "../src/config.js";
import { createDb } from "../src/db/client.js";
import { eq } from "drizzle-orm";
import { agentState, bets, markets as marketsTable } from "../src/db/schema.js";
import { insertDraft } from "../src/markets/service.js";
import type { MarketsChain } from "../src/markets/service.js";
import { register, testChain } from "./helpers.js";

const USD = 10_000_000n;
const addr = () => StrKey.encodeContract(randomBytes(32));

type Harness = Awaited<ReturnType<typeof harness>>;
let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

/** App with a fake chain: a 50/50 pot, programmable balances, slippage and submit behaviour. */
async function harness() {
  const { db, close } = await createDb({ memory: true });
  const clock = { now: new Date("2026-12-21T12:00:00Z") };
  const state = { opening: undefined as Promise<void> | undefined, slow: undefined as Promise<void> | undefined, fails: false, creates: 0, submits: 0, balance: 1_000n * USD, slip: false, shares: 0n, transfers: [] as { from: string; to: string; amount: bigint }[], transferSubmits: 0 };
  const chain: MarketsChain = {
    async createMarket() {
      state.creates++;
      await state.opening;
      await new Promise((r) => setTimeout(r, 30)); // a real create takes seconds
      return `create${state.creates}`;
    },
    async quote(_id, _side, amount) {
      return amount * 2n - amount / 100n; // about a 50% market
    },
    async priceBps() {
      return { yes: 5000, no: 5000 };
    },
    async prepareBuy() {
      return { authEntries: ["AAAA"], invocation: "BBBB", expirationLedger: 1060 };
    },
    async submitBuy(signedAuth, _inv, _caller, hooks) {
      state.submits++;
      if (state.slow) {
        hooks?.onSent?.("accepted");
        await state.slow;
        if (state.fails) throw new Error("tx accepted failed on-chain");
      }
      if (state.slip) throw new ContractCallError("HostError: Error(Contract, #10)");
      return { hash: `bet${state.submits}-${signedAuth[0]}`, shares: state.shares };
    },
    async balanceOf() {
      return state.balance;
    },
    async prepareTransfer(t) {
      state.transfers.push(t);
      return { authEntries: ["TTTT"], invocation: "XXXX", expirationLedger: 1060 };
    },
    async submitTransfer(signedAuth) {
      state.transferSubmits++;
      return { hash: `transfer${state.transferSubmits}-${signedAuth[0]}` };
    },
  };
  const app = buildApp({
    db,
    config: loadConfig({ NODE_ENV: "test" }),
    chain: testChain(),
    markets: chain,
    contracts: { markets: "CMARKETS", token: "CTOKEN" },
    now: () => clock.now,
  });
  const tunde = await register(app, "tunde", addr());
  const circle = (await app.inject({ method: "POST", url: "/api/circles", headers: { cookie: tunde.cookie }, payload: { name: "Yaba Ballers" } })).json();
  const creator = (await app.inject({ method: "GET", url: "/api/me", headers: { cookie: tunde.cookie } })).json().user;
  const draft = await insertDraft(db, {
    circleId: circle.id,
    creatorId: creator.id,
    question: "Will Saka score vs Chelsea?",
    kind: "player_goals",
    subject: { player: "Bukayo Saka", fixture: "ARS-CHE" },
    ruleText: "YES if Saka scores in 90 minutes plus stoppage.",
    sourceMode: "dual",
    closeAt: new Date("2026-12-22T17:30:00Z"),
    liquidity: 1_000n * USD,
    p0Bps: 5000,
  });
  return { app, db, clock, state, tunde, circle, draft, close: async () => (await app.close(), await close()) };
}

const DEST = "GBE3MF3N3HYENPEAEBRYK3DXUQUAV6WIMSW6EQZNQWVZ64W6GV6U435D";
const post = (hh: Harness, url: string, cookie: string, payload?: object) => hh.app.inject({ method: "POST", url, headers: { cookie }, payload });

describe("nobody waits longer than they have to", () => {
  const bet = async (hh: Harness) => {
    await post(hh, `/api/markets/${hh.draft.id}/create`, hh.tunde.cookie);
    const p = (await post(hh, "/api/bets/prepare", hh.tunde.cookie, { marketId: hh.draft.id, side: "yes", amount: String(10n * USD) })).json();
    return (await post(hh, "/api/bets/submit", hh.tunde.cookie, { marketId: hh.draft.id, signedAuth: ["S1"], invocation: p.invocation })).json();
  };
  const get = (hh: Harness, url: string, cookie = hh.tunde.cookie) => hh.app.inject({ method: "GET", url, headers: { cookie } });

  it("a_bet_is_answered_when_accepted_and_locked_when_it_confirms", async () => {
    h = await harness();
    let land!: () => void;
    h.state.slow = new Promise((r) => (land = r));
    h.state.shares = 19n * USD;
    const first = await bet(h);
    expect(first).toMatchObject({ hash: "accepted", shares: null }); // no payout is claimed yet
    const wait = get(h, `/api/bets/${first.id}`);
    land();
    expect((await wait).json()).toMatchObject({ shares: String(19n * USD) });
    const other = await register(h.app, "other", addr());
    expect((await get(h, `/api/bets/${first.id}`, other.cookie)).statusCode).toBe(404); // only the bettor
  });

  it("a_bet_that_fails_after_being_accepted_says_so_and_frees_the_limit", async () => {
    h = await harness();
    let land!: () => void;
    h.state.slow = new Promise((r) => (land = r));
    h.state.fails = true;
    const first = await bet(h);
    const wait = get(h, `/api/bets/${first.id}`);
    land();
    const res = await wait;
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(res.json().error).toMatch(/Nothing was charged/);
    expect((await get(h, "/api/me")).json().leftToday).toBe(String(1_000n * USD));
  });

  it("the_app_keeps_working_while_a_market_opens", async () => {
    // The database used to be locked for the whole on-chain wait.
    h = await harness();
    let open!: () => void;
    h.state.opening = new Promise((r) => (open = r));
    const opening = post(h, `/api/markets/${h.draft.id}/create`, h.tunde.cookie);
    await vi.waitFor(() => expect(h!.state.creates).toBe(1));
    expect((await get(h, "/api/me")).statusCode).toBe(200); // hangs here if the database is held
    open();
    expect((await opening).json().status).toBe("open");
  });
});

describe("markets", () => {
  it("two_parallel_creates_make_one_market", async () => {
    h = await harness();
    const [a, b] = await Promise.all([
      post(h, `/api/markets/${h.draft.id}/create`, h.tunde.cookie),
      post(h, `/api/markets/${h.draft.id}/create`, h.tunde.cookie),
    ]);
    expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
    expect(a.json().id).toBe(b.json().id);
    expect(a.json().status).toBe("open");
    expect(h.state.creates).toBe(1);
  });

  it("only_circle_members_can_create_or_bet", async () => {
    h = await harness();
    const stranger = await register(h.app, "stranger", addr());
    expect((await post(h, `/api/markets/${h.draft.id}/create`, stranger.cookie)).statusCode).toBe(403);
    await post(h, `/api/markets/${h.draft.id}/create`, h.tunde.cookie);
    const bet = await post(h, "/api/bets/prepare", stranger.cookie, { marketId: h.draft.id, side: "yes", amount: String(10n * USD) });
    expect(bet.statusCode).toBe(403);
  });

  it("quote_returns_payout_and_odds", async () => {
    h = await harness();
    await post(h, `/api/markets/${h.draft.id}/create`, h.tunde.cookie);
    const q = await h.app.inject({ method: "GET", url: `/api/markets/${h.draft.id}/quote?side=yes&amount=${10n * USD}`, headers: { cookie: h.tunde.cookie } });
    expect(q.json()).toEqual({ shares: String(199_000_000n), payout: String(199_000_000n), yesBps: 5000, noBps: 5000 });
  });

  it("prepare_rejects_amount_above_balance_with_clear_message", async () => {
    h = await harness();
    await post(h, `/api/markets/${h.draft.id}/create`, h.tunde.cookie);
    h.state.balance = 40n * USD;
    const res = await post(h, "/api/bets/prepare", h.tunde.cookie, { marketId: h.draft.id, side: "yes", amount: String(50n * USD) });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("You have $40.00. Pick that or less.");
  });

  it("bet_over_half_the_balance_comes_back_with_a_gentle_warning", async () => {
    h = await harness();
    await post(h, `/api/markets/${h.draft.id}/create`, h.tunde.cookie);
    h.state.balance = 100n * USD;
    const big = await post(h, "/api/bets/prepare", h.tunde.cookie, { marketId: h.draft.id, side: "yes", amount: String(60n * USD) });
    expect(big.statusCode).toBe(200);
    expect(big.json().warning).toMatch(/more than half/);
    const small = await post(h, "/api/bets/prepare", h.tunde.cookie, { marketId: h.draft.id, side: "yes", amount: String(50n * USD) });
    expect(small.json().warning).toBeUndefined();
  });

  it("not_now_ends_banterai_conversation_for_members_only", async () => {
    h = await harness();
    await h.db.insert(agentState).values({ circleId: h.circle.id, claim: { kind: "draw" }, marketId: h.draft.id, updatedAt: h.clock.now });
    const outsider = await register(h.app, "stranger", addr());
    expect((await post(h, `/api/markets/${h.draft.id}/dismiss`, outsider.cookie)).statusCode).toBe(403);
    expect(await h.db.select().from(agentState)).toHaveLength(1);
    expect((await post(h, `/api/markets/${h.draft.id}/dismiss`, h.tunde.cookie)).statusCode).toBe(204);
    expect(await h.db.select().from(agentState)).toHaveLength(0);
  });

  it("circle_markets_show_odds_pot_who_is_in_and_my_position", async () => {
    h = await harness();
    await post(h, `/api/markets/${h.draft.id}/create`, h.tunde.cookie);
    const ada = await register(h.app, "ada", addr());
    await post(h, "/api/circles/join", ada.cookie, { inviteCode: h.circle.inviteCode });
    const me = async (cookie: string) => (await h!.app.inject({ method: "GET", url: "/api/me", headers: { cookie } })).json().user;
    const [tundeId, adaId] = [(await me(h.tunde.cookie)).id, (await me(ada.cookie)).id];
    await h.db.insert(bets).values([
      { marketId: h.draft.id, userId: tundeId, side: "no", amount: 10n * USD, shares: 2632n * USD / 100n, yesBpsAfter: 5400, txHash: "b1" },
      { marketId: h.draft.id, userId: adaId, side: "yes", amount: 40n * USD, shares: 74n * USD, yesBpsAfter: 6200, txHash: "b2" },
    ]);
    const res = await h.app.inject({ method: "GET", url: `/api/circles/${h.circle.id}/markets`, headers: { cookie: h.tunde.cookie } });
    expect(res.statusCode).toBe(200);
    const [card] = res.json().markets;
    expect(card).toMatchObject({ id: h.draft.id, status: "open", yesBps: 6200, pot: String(50n * USD), ruleText: expect.stringContaining("90 minutes") });
    expect(card.whoIsIn).toEqual([
      { handle: "ada", side: "yes", amount: String(40n * USD) },
      { handle: "tunde", side: "no", amount: String(10n * USD) },
    ]);
    // The chat shows the latest few bets, newest last, and folds the rest (owner, 2026-12-21).
    expect(card.betCount).toBe(2);
    expect(card.recentBets).toEqual([
      { handle: "tunde", side: "no", amount: String(10n * USD), at: expect.any(String) },
      { handle: "ada", side: "yes", amount: String(40n * USD), at: expect.any(String) },
    ]);
    // "You: NO $10.00 · pays $26.32"
    expect(card.mine).toEqual({ yes: { paidIn: "0", payout: "0" }, no: { paidIn: String(10n * USD), payout: String(2632n * USD / 100n) } });
    const single = await h.app.inject({ method: "GET", url: `/api/markets/${h.draft.id}`, headers: { cookie: ada.cookie } });
    expect(single.json().market).toMatchObject({ id: h.draft.id, yesBps: 6200, mine: { yes: { payout: String(74n * USD) } } });
    const stranger = await register(h.app, "stranger", addr());
    expect((await h.app.inject({ method: "GET", url: `/api/markets/${h.draft.id}`, headers: { cookie: stranger.cookie } })).statusCode).toBe(403);
  });

  it("odds_start_at_the_opening_price_before_any_bet", async () => {
    h = await harness();
    const res = await h.app.inject({ method: "GET", url: `/api/circles/${h.circle.id}/markets`, headers: { cookie: h.tunde.cookie } });
    expect(res.json().markets[0]).toMatchObject({ status: "draft", yesBps: 5000, pot: "0", whoIsIn: [] });
  });

  it("balance_comes_from_the_chain", async () => {
    h = await harness();
    h.state.balance = 734n * USD;
    const res = await h.app.inject({ method: "GET", url: "/api/me/balance", headers: { cookie: h.tunde.cookie } });
    expect(res.json()).toEqual({ balance: String(734n * USD) });
  });

  it("prepare_tells_the_browser_what_to_sign_and_until_when", async () => {
    h = await harness();
    await post(h, `/api/markets/${h.draft.id}/create`, h.tunde.cookie);
    const res = await post(h, "/api/bets/prepare", h.tunde.cookie, { marketId: h.draft.id, side: "yes", amount: String(10n * USD) });
    expect(res.json()).toMatchObject({ authEntries: ["AAAA"], invocation: "BBBB", expirationLedger: 1060 });
  });

  it("app_config_names_the_contracts_the_browser_checks", async () => {
    h = await harness();
    const res = await h.app.inject({ method: "GET", url: "/api/config" });
    expect(res.json()).toEqual({ markets: "CMARKETS", token: "CTOKEN", network: "testnet", explorer: "https://stellar.expert/explorer/testnet/tx/" });
  });

  it("circle_list_counts_only_markets_still_taking_bets", async () => {
    h = await harness();
    const list = async () => (await h!.app.inject({ method: "GET", url: "/api/circles", headers: { cookie: h!.tunde.cookie } })).json().circles[0];
    expect((await list()).liveMarkets).toBe(0); // a draft isn't live
    await post(h, `/api/markets/${h.draft.id}/create`, h.tunde.cookie);
    expect((await list()).liveMarkets).toBe(1);
    h.clock.now = new Date("2026-12-22T17:30:00Z"); // kickoff: betting closed
    expect((await list()).liveMarkets).toBe(0);
  });

  it("me_says_how_much_is_left_today_and_when_the_next_top_up_is", async () => {
    h = await harness();
    await post(h, `/api/markets/${h.draft.id}/create`, h.tunde.cookie);
    const me = async () => (await h!.app.inject({ method: "GET", url: "/api/me", headers: { cookie: h!.tunde.cookie } })).json();
    expect(await me()).toMatchObject({ leftToday: String(1_000n * USD), faucetNextAt: "2026-12-22T12:00:00.000Z" });
    const prep = await post(h, "/api/bets/prepare", h.tunde.cookie, { marketId: h.draft.id, side: "yes", amount: String(40n * USD) });
    await post(h, "/api/bets/submit", h.tunde.cookie, { marketId: h.draft.id, signedAuth: ["S1"], invocation: prep.json().invocation });
    expect((await me()).leftToday).toBe(String(960n * USD));
  });

  it("withdraw_checks_address_amount_and_balance", async () => {
    h = await harness();
    h.state.balance = 100n * USD;
    const prep = (to: string, amount: string) => post(h!, "/api/wallet/withdraw/prepare", h!.tunde.cookie, { to, amount });
    const me = (await h.app.inject({ method: "GET", url: "/api/me", headers: { cookie: h.tunde.cookie } })).json().user;
    expect((await prep("not-an-address", String(10n * USD))).statusCode).toBe(400);
    expect((await prep(me.accountAddress, String(10n * USD))).statusCode).toBe(400); // to yourself
    expect((await prep(DEST, "10.5")).statusCode).toBe(400); // stroops only, no decimals
    const over = await prep(DEST, String(150n * USD));
    expect(over.statusCode).toBe(400);
    expect(over.json().error).toBe("You have $100.00. Withdraw that or less.");
    const ok = await prep(DEST, String(25n * USD));
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ authEntries: ["TTTT"], invocation: "XXXX", expirationLedger: 1060 });
    expect(h.state.transfers.at(-1)).toEqual({ from: me.accountAddress, to: DEST, amount: 25n * USD });
  });

  it("withdrawals_count_toward_the_daily_limit_and_show_in_the_ledger", async () => {
    h = await harness();
    await post(h, `/api/markets/${h.draft.id}/create`, h.tunde.cookie);
    h.state.balance = 2_000n * USD;
    const p1 = await post(h, "/api/wallet/withdraw/prepare", h.tunde.cookie, { to: DEST, amount: String(600n * USD) });
    const sent = await post(h, "/api/wallet/withdraw/submit", h.tunde.cookie, { signedAuth: ["W1"], invocation: p1.json().invocation });
    expect(sent.statusCode).toBe(200);
    expect(sent.json().hash).toBe("transfer1-W1");
    // The same signature again returns the first result: nothing is sent twice.
    const again = await post(h, "/api/wallet/withdraw/submit", h.tunde.cookie, { signedAuth: ["W1"], invocation: p1.json().invocation });
    expect(again.json().hash).toBe("transfer1-W1");
    expect(h.state.transferSubmits).toBe(1);
    const me = (await h.app.inject({ method: "GET", url: "/api/me", headers: { cookie: h.tunde.cookie } })).json();
    expect(me.leftToday).toBe(String(400n * USD));
    const bet = await post(h, "/api/bets/prepare", h.tunde.cookie, { marketId: h.draft.id, side: "yes", amount: String(500n * USD) });
    expect(bet.json().error).toMatch(/\$400\.00 left today/);
    const ledger = (await h.app.inject({ method: "GET", url: "/api/ledger", headers: { cookie: h.tunde.cookie } })).json().rows;
    expect(ledger.find((r: any) => r.kind === "withdrawal")).toMatchObject({ amount: String(-600n * USD), tx: "transfer1-W1", detail: `To ${DEST.slice(0, 4)}…${DEST.slice(-4)}` });
  });

  it("matchday_leaderboard_and_my_bets_endpoints", async () => {
    h = await harness();
    await post(h, `/api/markets/${h.draft.id}/create`, h.tunde.cookie);
    const me = (await h.app.inject({ method: "GET", url: "/api/me", headers: { cookie: h.tunde.cookie } })).json().user;
    // A public Matchday market, and Tunde's bets on both.
    const pub = await insertDraft(h.db, { circleId: null, creatorId: null, question: "Will Arsenal beat Chelsea?", kind: "team_win", subject: { fixture: { key: "arsenal|chelsea|2026-12-22", league: "eng.1", providerIds: {}, kickoffUtc: "2026-12-22T17:30:00Z" }, spec: { kind: "team_win", teamKey: "arsenal" } }, ruleText: "r", sourceMode: "dual", closeAt: new Date("2026-12-22T17:30:00Z"), liquidity: 5_000n * USD, p0Bps: 5000 });
    await h.db.update(marketsTable).set({ status: "open" }).where(eq(marketsTable.id, pub.id));
    await h.db.insert(bets).values([
      { marketId: h.draft.id, userId: me.id, side: "yes", amount: 10n * USD, shares: 19n * USD, yesBpsAfter: 5200, txHash: "c1" },
      { marketId: pub.id, userId: me.id, side: "no", amount: 5n * USD, shares: 9n * USD, yesBpsAfter: 4900, txHash: "c2" },
    ]);
    const get = (url: string, cookie = h!.tunde.cookie) => h!.app.inject({ method: "GET", url, headers: { cookie } });
    const md = (await get("/api/matchday")).json().markets;
    expect(md.map((m: any) => m.id)).toEqual([pub.id]); // public only, never a circle's market
    expect(md[0].match).toEqual({ home: "Arsenal", away: "Chelsea", league: "Premier League" });
    const mine = (await get("/api/me/bets")).json().markets;
    expect(mine.map((m: any) => m.id).sort()).toEqual([h.draft.id, pub.id].sort());
    expect((await get(`/api/leaderboard?circleId=${h.circle.id}`)).statusCode).toBe(200);
    const stranger = await register(h.app, "stranger", addr());
    expect((await get(`/api/leaderboard?circleId=${h.circle.id}`, stranger.cookie)).statusCode).toBe(403);
    expect((await get("/api/leaderboard?period=week")).json()).toEqual({ rows: [] }); // nothing settled yet
  });

  it("prepare_rejects_amount_above_user_limit", async () => {
    h = await harness();
    await post(h, `/api/markets/${h.draft.id}/create`, h.tunde.cookie);
    await h.app.inject({ method: "PATCH", url: "/api/me/limits", headers: { cookie: h.tunde.cookie }, payload: { perBet: String(20n * USD) } });
    const res = await post(h, "/api/bets/prepare", h.tunde.cookie, { marketId: h.draft.id, side: "yes", amount: String(25n * USD) });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("Your limit is $20.00 per position.");
  });

  it("prepare_counts_todays_bets_against_the_daily_limit", async () => {
    h = await harness();
    await post(h, `/api/markets/${h.draft.id}/create`, h.tunde.cookie);
    h.state.balance = 5_000n * USD;
    h.state.shares = 900n * USD;
    for (const n of [1, 2]) {
      const p = await post(h, "/api/bets/prepare", h.tunde.cookie, { marketId: h.draft.id, side: "yes", amount: String(450n * USD) });
      expect(p.statusCode).toBe(200);
      const s = await post(h, "/api/bets/submit", h.tunde.cookie, { marketId: h.draft.id, signedAuth: [`sig${n}`], invocation: p.json().invocation });
      expect(s.statusCode).toBe(200);
    }
    const third = await post(h, "/api/bets/prepare", h.tunde.cookie, { marketId: h.draft.id, side: "no", amount: String(150n * USD) });
    expect(third.statusCode).toBe(400);
    expect(third.json().error).toBe("That would pass your $1,000.00 daily limit. $100.00 left today.");
  });

  it("prepare_rejects_malformed_amounts", async () => {
    h = await harness();
    await post(h, `/api/markets/${h.draft.id}/create`, h.tunde.cookie);
    for (const amount of ["0", "-5", "1,000", "10abc", "12.5", ""]) {
      const res = await post(h, "/api/bets/prepare", h.tunde.cookie, { marketId: h.draft.id, side: "yes", amount });
      expect(res.statusCode, amount).toBe(400);
    }
  });

  it("prepare_returns_min_shares_at_95_percent_of_quote", async () => {
    h = await harness();
    await post(h, `/api/markets/${h.draft.id}/create`, h.tunde.cookie);
    const res = await post(h, "/api/bets/prepare", h.tunde.cookie, { marketId: h.draft.id, side: "yes", amount: String(10n * USD) });
    expect(res.json()).toMatchObject({ authEntries: ["AAAA"], invocation: "BBBB", quotedShares: "199000000", minShares: "189050000" });
  });

  it("resubmit_same_signed_entry_returns_same_hash", async () => {
    h = await harness();
    await post(h, `/api/markets/${h.draft.id}/create`, h.tunde.cookie);
    h.state.shares = 19n * USD;
    const p = (await post(h, "/api/bets/prepare", h.tunde.cookie, { marketId: h.draft.id, side: "yes", amount: String(10n * USD) })).json();
    const body = { marketId: h.draft.id, signedAuth: ["same"], invocation: p.invocation };
    const [a, b] = await Promise.all([post(h, "/api/bets/submit", h.tunde.cookie, body), post(h, "/api/bets/submit", h.tunde.cookie, body)]);
    expect(a.json()).toEqual(b.json());
    expect(h.state.submits).toBe(1);
    expect(a.json()).toMatchObject({ hash: "bet1-same", shares: String(19n * USD) });
  });

  it("slippage_returns_409_with_new_quote", async () => {
    h = await harness();
    await post(h, `/api/markets/${h.draft.id}/create`, h.tunde.cookie);
    const p = (await post(h, "/api/bets/prepare", h.tunde.cookie, { marketId: h.draft.id, side: "yes", amount: String(10n * USD) })).json();
    h.state.slip = true;
    const res = await post(h, "/api/bets/submit", h.tunde.cookie, { marketId: h.draft.id, signedAuth: ["x"], invocation: p.invocation });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "odds_moved", newQuote: "199000000" });
    // Nothing was charged, so the failed attempt does not count toward today's limit.
    h.state.slip = false;
    const retry = await post(h, "/api/bets/submit", h.tunde.cookie, { marketId: h.draft.id, signedAuth: ["x2"], invocation: p.invocation });
    expect(retry.statusCode).toBe(200);
  });

  it("bet_after_close_rejected_before_signing", async () => {
    h = await harness();
    await post(h, `/api/markets/${h.draft.id}/create`, h.tunde.cookie);
    h.clock.now = new Date("2026-12-22T17:30:00Z");
    const res = await post(h, "/api/bets/prepare", h.tunde.cookie, { marketId: h.draft.id, side: "yes", amount: String(10n * USD) });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe("This market closed at kickoff.");
  });

  it("draft_markets_cannot_take_bets", async () => {
    h = await harness();
    const res = await post(h, "/api/bets/prepare", h.tunde.cookie, { marketId: h.draft.id, side: "yes", amount: String(10n * USD) });
    expect(res.statusCode).toBe(409);
  });
});
