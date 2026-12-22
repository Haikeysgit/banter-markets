// Money is never moved twice and never misreported: dropped replies, restarts, two requests at
// once, and markets edited while they open.
import { StrKey } from "@stellar/stellar-sdk";
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildApp } from "../src/app.js";
import { ContractCallError, OutcomeUnknownError } from "../src/chain/errors.js";
import { loadConfig } from "../src/config.js";
import { createDb } from "../src/db/client.js";
import { withdrawals } from "../src/db/schema.js";
import { insertDraft, replaceDraft, type MarketsChain, type TxOutcome } from "../src/markets/service.js";
import { reconcile } from "../src/markets/submissions.js";
import { register, testChain } from "./helpers.js";

const USD = 10_000_000n;
const DEST = "GBE3MF3N3HYENPEAEBRYK3DXUQUAV6WIMSW6EQZNQWVZ64W6GV6U435D";

async function harness() {
  const { db, close } = await createDb({ memory: true });
  const clock = { now: new Date("2026-12-21T12:00:00Z") };
  const state = {
    /** The next sends go out, and we never hear back. */
    unknown: false,
    noTrust: false,
    creates: 0,
    submits: 0,
    prepares: 0,
    opening: undefined as Promise<void> | undefined,
    onChain: new Map<string, TxOutcome>(),
  };
  const send = async (hooks?: { beforeSend?: (hash: string) => void | Promise<void> }) => {
    const hash = `tx${++state.submits}`;
    await hooks?.beforeSend?.(hash);
    if (state.unknown) throw new OutcomeUnknownError(hash);
    return hash;
  };
  const chain: MarketsChain = {
    async createMarket() {
      state.creates++;
      await state.opening;
      return `create${state.creates}`;
    },
    quote: async (_id, _side, amount) => amount * 2n,
    priceBps: async () => ({ yes: 5000, no: 5000 }),
    prepareBuy: async () => ({ authEntries: ["A"], invocation: `call${++state.prepares}`, expirationLedger: 60 }),
    submitBuy: async (_auth, _inv, _caller, hooks) => ({ hash: await send(hooks), shares: 1n * USD }),
    balanceOf: async () => 5_000n * USD,
    async prepareTransfer() {
      if (state.noTrust) throw new ContractCallError("HostError: Error(Contract, #13) trustline entry is missing for account");
      return { authEntries: ["T"], invocation: `call${++state.prepares}`, expirationLedger: 60 };
    },
    submitTransfer: async (_auth, _inv, _caller, hooks) => ({ hash: await send(hooks) }),
    txOutcome: async (hash) => state.onChain.get(hash) ?? { status: "missing", ledgerTime: clock.now },
  };
  const app = buildApp({ db, config: loadConfig({ NODE_ENV: "test" }), chain: testChain(), markets: chain, now: () => clock.now });
  const { cookie } = await register(app, "tunde", StrKey.encodeContract(randomBytes(32)));
  const post = (url: string, payload?: object) => app.inject({ method: "POST", url: `/api${url}`, headers: { cookie }, payload });
  const get = (url: string) => app.inject({ method: "GET", url: `/api${url}`, headers: { cookie } });
  const circle = (await post("/circles", { name: "Yaba Ballers" })).json();
  const me = (await get("/me")).json().user;
  const draft = await insertDraft(db, {
    circleId: circle.id,
    creatorId: me.id,
    question: "Will Saka score vs Chelsea?",
    kind: "player_goals",
    subject: {},
    ruleText: "YES if Saka scores.",
    sourceMode: "dual",
    closeAt: new Date("2026-12-22T17:30:00Z"),
    liquidity: 1_000n * USD,
    p0Bps: 5000,
  });
  return {
    db,
    chain,
    clock,
    state,
    draft,
    post,
    get,
    open: () => post(`/markets/${draft.id}/create`),
    left: async () => BigInt((await get("/me")).json().leftToday) / USD,
    prepare: async (dollars: bigint) => (await post("/bets/prepare", { marketId: draft.id, side: "yes", amount: String(dollars * USD) })).json().invocation as string,
    submit: (sig: string, invocation: string) => post("/bets/submit", { marketId: draft.id, signedAuth: [sig], invocation }),
    setDaily: (dollars: bigint) => app.inject({ method: "PATCH", url: "/api/me/limits", headers: { cookie }, payload: { daily: String(dollars * USD) } }),
    later: (minutes: number) => (clock.now = new Date(clock.now.getTime() + minutes * 60_000)),
    settle: () => reconcile(db, chain, clock.now),
    close: async () => (await app.close(), await close()),
  };
}

let h: Awaited<ReturnType<typeof harness>>;
beforeEach(async () => void (h = await harness()));
afterEach(() => h.close());

describe("a bet we lost track of", () => {
  beforeEach(async () => void (await h.open()));

  it("is_still_being_checked_never_called_failed", async () => {
    h.state.unknown = true;
    const inv = await h.prepare(100n);
    const res = await h.submit("S1", inv);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ hash: "tx1", shares: null });
    expect(await h.left()).toBe(900n); // it may have gone in, so it still counts
    const again = await h.submit("S1", inv);
    expect(again.json()).toMatchObject({ id: res.json().id, shares: null });
    expect(h.state.submits).toBe(1); // the same signature is never sent twice
  });

  it("is_finished_from_the_chain_after_a_restart", async () => {
    h.state.unknown = true;
    const { id } = (await h.submit("S1", await h.prepare(100n))).json();
    await h.settle(); // the network hasn't got it yet, and it could still land
    expect((await h.get(`/bets/${id}`)).json()).toMatchObject({ shares: null });
    h.state.onChain.set("tx1", { status: "success", shares: 190n * USD });
    await h.settle();
    expect((await h.get(`/bets/${id}`)).json()).toEqual({ id, hash: "tx1", shares: String(190n * USD) });
  });

  it("is_released_only_once_its_signature_can_no_longer_be_used", async () => {
    h.state.unknown = true;
    const { id } = (await h.submit("S1", await h.prepare(100n))).json();
    h.later(5);
    await h.settle();
    expect(await h.left()).toBe(900n); // too soon to be sure
    h.later(6);
    await h.settle();
    expect(await h.left()).toBe(1_000n);
    const res = await h.get(`/bets/${id}`);
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatch(/Nothing was charged/);
  });

  it("is_released_at_once_when_the_chain_refused_it", async () => {
    h.state.unknown = true;
    await h.submit("S1", await h.prepare(100n));
    h.state.onChain.set("tx1", { status: "failed" });
    await h.settle();
    expect(await h.left()).toBe(1_000n);
  });

  it("stays_put_while_stellar_cannot_be_reached", async () => {
    h.state.unknown = true;
    await h.submit("S1", await h.prepare(100n));
    h.later(60);
    h.chain.txOutcome = async () => {
      throw new Error("rpc down");
    };
    await h.settle();
    expect(await h.left()).toBe(900n);
  });
});

describe("limits hold when requests arrive together", () => {
  it("two_bets_at_once_cannot_pass_the_daily_limit", async () => {
    await h.open();
    const invs = [await h.prepare(400n), await h.prepare(400n), await h.prepare(400n)];
    const res = await Promise.all(invs.map((inv, i) => h.submit(`S${i}`, inv)));
    expect(res.map((r) => r.statusCode).sort()).toEqual([200, 200, 400]);
    expect(h.state.submits).toBe(2);
    expect(await h.left()).toBe(200n);
  });

  it("a_bet_and_a_withdrawal_share_the_limit", async () => {
    await h.open();
    await h.setDaily(500n);
    const bet = await h.prepare(400n);
    const w = (await h.post("/wallet/withdraw/prepare", { to: DEST, amount: String(400n * USD) })).json();
    const res = await Promise.all([h.submit("S1", bet), h.post("/wallet/withdraw/submit", { signedAuth: ["W1"], invocation: w.invocation })]);
    expect(res.map((r) => r.statusCode).sort()).toEqual([200, 400]);
  });
});

describe("withdrawals", () => {
  it("a_withdrawal_with_no_answer_never_says_nothing_was_sent", async () => {
    h.state.unknown = true;
    const w = (await h.post("/wallet/withdraw/prepare", { to: DEST, amount: String(100n * USD) })).json();
    const res = await h.post("/wallet/withdraw/submit", { signedAuth: ["W1"], invocation: w.invocation });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ hash: "tx1", done: false });
    expect(await h.left()).toBe(900n);
    h.state.onChain.set("tx1", { status: "success" });
    await h.settle();
    expect((await h.get(`/wallet/withdraw/${res.json().id}`)).json()).toMatchObject({ hash: "tx1", done: true });
    expect((await h.db.select().from(withdrawals))[0].status).toBe("done");
  });

  it("an_address_that_cannot_hold_test_usd_is_explained", async () => {
    h.state.noTrust = true;
    const res = await h.post("/wallet/withdraw/prepare", { to: DEST, amount: String(10n * USD) });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(/can't receive test USD/);
  });
});

describe("a market on its way to the chain", () => {
  it("that_could_not_open_says_so_and_can_be_tried_again", async () => {
    const create = h.chain.createMarket;
    h.chain.createMarket = async () => {
      throw new Error("503 from the node");
    };
    const res = await h.open();
    expect(res.statusCode).toBe(502);
    expect(res.json().error).toMatch(/Couldn't open the market on Stellar/);
    h.chain.createMarket = create;
    expect((await h.open()).json().status).toBe("open");
  });

  it("that_did_open_before_we_lost_track_is_simply_open", async () => {
    h.chain.createMarket = async () => {
      throw new ContractCallError("HostError: Error(Contract, #2)");
    };
    expect((await h.open()).json().status).toBe("open");
  });

  it("cannot_be_rewritten", async () => {
    // What was sent is final: changing it now would show one question and settle another.
    let go!: () => void;
    h.state.opening = new Promise((r) => (go = r));
    const opening = h.open();
    await vi.waitFor(() => expect(h.state.creates).toBe(1));
    const { circleId, creatorId, kind, ruleText, sourceMode, closeAt, liquidity, p0Bps } = h.draft;
    const edit = { circleId, creatorId, kind, subject: {}, ruleText, sourceMode, closeAt, liquidity, p0Bps, question: "Will Palmer score vs Arsenal?" };
    expect(await replaceDraft(h.db, h.draft.id, edit)).toBeUndefined();
    go();
    expect((await opening).json().question).toBe("Will Saka score vs Chelsea?");
  });
});
