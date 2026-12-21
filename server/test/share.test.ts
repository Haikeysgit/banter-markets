import { StrKey } from "@stellar/stellar-sdk";
import { eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { createDb } from "../src/db/client.js";
import { bets, markets, payouts, users } from "../src/db/schema.js";
import type { MarketsChain } from "../src/markets/service.js";
import { insertDraft } from "../src/markets/service.js";
import { register, testChain } from "./helpers.js";

const USD = 10_000_000n;
const addr = () => StrKey.encodeContract(randomBytes(32));

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

async function harness() {
  const { db, close: c } = await createDb({ memory: true });
  const chain: MarketsChain = {
    createMarket: async () => "create1",
    quote: async (_id, _s, amount) => amount * 2n,
    priceBps: async () => ({ yes: 6200, no: 3800 }),
    prepareBuy: async () => ({ authEntries: ["AAAA"], invocation: "BBBB", expirationLedger: 100 }),
    submitBuy: async () => ({ hash: "bet1", shares: 0n }),
    balanceOf: async () => 1_000n * USD,
  };
  const app = buildApp({ db, config: loadConfig({ NODE_ENV: "test", WEB_ORIGIN: "https://banter.example" }), chain: testChain(), markets: chain, now: () => new Date("2026-12-21T12:00:00Z") });
  close = async () => (await app.close(), await c());
  const tunde = await register(app, "tunde", addr());
  await db.update(users).set({ displayName: "Tunde Bakare" }).where(eq(users.handle, "tunde"));
  const circle = (await app.inject({ method: "POST", url: "/api/circles", headers: { cookie: tunde.cookie }, payload: { name: "Yaba Ballers" } })).json();
  const creator = (await app.inject({ method: "GET", url: "/api/me", headers: { cookie: tunde.cookie } })).json().user;
  const m = await insertDraft(db, {
    circleId: circle.id,
    creatorId: creator.id,
    question: "Will Saka score against Chelsea?",
    kind: "player_stat",
    subject: { fixture: { key: "arsenal|chelsea|2026-12-22", league: "eng.1", providerIds: {}, kickoffUtc: "2026-12-22T17:30:00Z" }, spec: {} },
    ruleText: "YES if Saka scores in 90 minutes plus stoppage.",
    sourceMode: "dual",
    closeAt: new Date("2026-12-22T17:30:00Z"),
    liquidity: 1_000n * USD,
    p0Bps: 5000,
  });
  await app.inject({ method: "POST", url: `/api/markets/${m.id}/create`, headers: { cookie: tunde.cookie } });
  await db.insert(bets).values({ marketId: m.id, userId: creator.id, side: "yes", amount: 20n * USD, shares: 32n * USD, yesBpsAfter: 6200, txHash: "betA" });
  const call = (method: "GET" | "POST" | "DELETE", url: string, cookie?: string, payload?: object) => app.inject({ method, url, headers: cookie ? { cookie } : {}, payload });
  return { app, db, tunde, creator, circle, m, call };
}

describe("share cards and receipts", () => {
  it("unshared_market_has_no_public_url", async () => {
    const h = await harness();
    expect((await h.call("GET", `/m/${"a".repeat(22)}`)).statusCode).toBe(404);
    expect((await h.call("GET", `/api/shared/${"a".repeat(22)}`)).statusCode).toBe(404);
  });

  it("share_returns_og_tags_and_image", async () => {
    const h = await harness();
    const res = await h.call("POST", `/api/markets/${h.m.id}/share`, h.tunde.cookie);
    expect(res.statusCode).toBe(200);
    const url: string = res.json().url;
    expect(url).toMatch(/^https:\/\/banter\.example\/m\/[0-9A-Za-z]{22}$/); // 128 bits in base62, on our own domain
    // Sharing twice gives the same link.
    expect((await h.call("POST", `/api/markets/${h.m.id}/share`, h.tunde.cookie)).json().url).toBe(url);
    const path = new URL(url).pathname;
    const page = await h.call("GET", path);
    expect(page.statusCode).toBe(200);
    expect(page.headers["content-type"]).toMatch(/text\/html/);
    expect(page.body).toContain(`<meta property="og:title" content="Will Saka score against Chelsea?"`);
    expect(page.body).toContain(`<meta property="og:image" content="https://banter.example${path}/card.png"`);
    expect(page.body).toContain(`<meta name="twitter:card" content="summary_large_image"`);
    const img = await h.call("GET", `${path}/card.png`);
    expect(img.statusCode).toBe(200);
    expect(img.headers["content-type"]).toBe("image/png");
    const png = img.rawPayload;
    expect(png.subarray(1, 4).toString()).toBe("PNG");
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 630]);
  });

  it("only_the_creator_can_share", async () => {
    const h = await harness();
    const ada = await register(h.app, "ada", addr());
    await h.call("POST", "/api/circles/join", ada.cookie, { inviteCode: h.circle.inviteCode });
    expect((await h.call("POST", `/api/markets/${h.m.id}/share`, ada.cookie)).statusCode).toBe(403);
  });

  it("unshare_returns_404", async () => {
    const h = await harness();
    const url: string = (await h.call("POST", `/api/markets/${h.m.id}/share`, h.tunde.cookie)).json().url;
    expect((await h.call("DELETE", `/api/markets/${h.m.id}/share`, h.tunde.cookie)).statusCode).toBe(204);
    const path = new URL(url).pathname;
    expect((await h.call("GET", path)).statusCode).toBe(404);
    expect((await h.call("GET", `${path}/card.png`)).statusCode).toBe(404);
  });

  it("card_shows_handles_never_display_names", async () => {
    const h = await harness();
    const url: string = (await h.call("POST", `/api/markets/${h.m.id}/share`, h.tunde.cookie)).json().url;
    const id = new URL(url).pathname.split("/")[2];
    const shared = await h.call("GET", `/api/shared/${id}`);
    expect(shared.statusCode).toBe(200);
    expect(shared.json().market).toMatchObject({ question: "Will Saka score against Chelsea?", yesBps: 6200, whoIsIn: [{ handle: "tunde", side: "yes", amount: String(20n * USD) }] });
    for (const body of [shared.body, (await h.call("GET", `/m/${id}`)).body]) expect(body).not.toContain("Tunde Bakare");
    expect(shared.json().market.mine).toBeUndefined(); // nobody's position on a public page
  });

  it("non_member_bets_via_link_but_cannot_read_circle", async () => {
    const h = await harness();
    const stranger = await register(h.app, "stranger", addr());
    const bet = () => h.call("POST", "/api/bets/prepare", stranger.cookie, { marketId: h.m.id, side: "yes", amount: String(10n * USD) });
    expect((await bet()).statusCode).toBe(403); // not shared yet: circle only
    await h.call("POST", `/api/markets/${h.m.id}/share`, h.tunde.cookie);
    expect((await bet()).statusCode).toBe(200);
    expect((await h.call("GET", `/api/markets/${h.m.id}`, stranger.cookie)).statusCode).toBe(200);
    expect((await h.call("GET", `/api/circles/${h.circle.id}/messages`, stranger.cookie)).statusCode).toBe(403);
    expect((await h.call("GET", `/api/circles/${h.circle.id}/markets`, stranger.cookie)).statusCode).toBe(403);
    expect((await h.call("GET", "/api/circles", stranger.cookie)).json().circles).toEqual([]); // not added to the circle
  });

  it("receipt_payouts_match_onchain_amounts", async () => {
    const h = await harness();
    const url: string = (await h.call("POST", `/api/markets/${h.m.id}/share`, h.tunde.cookie)).json().url;
    const id = new URL(url).pathname.split("/")[2];
    // Settled YES; the indexer recorded the on-chain paid event.
    await h.db.update(markets).set({ status: "resolved_yes", resolvedTx: "resolveTx" }).where(eq(markets.id, h.m.id));
    await h.db.insert(payouts).values({ eventId: "e1", marketId: h.m.id, userId: h.creator.id, address: h.creator.accountAddress, amount: 32n * USD, txHash: "payTx" });
    const receipt = (await h.call("GET", `/api/shared/${id}`)).json().receipt;
    expect(receipt).toEqual({
      outcome: "yes",
      resolveTx: "https://stellar.expert/explorer/testnet/tx/resolveTx",
      winners: [{ handle: "tunde", paid: String(32n * USD), stake: String(20n * USD), tx: "https://stellar.expert/explorer/testnet/tx/payTx" }],
    });
    const page = (await h.call("GET", `/m/${id}`)).body;
    expect(page).toContain("Settled YES");
  });

  it("the_built_app_is_served_with_share_tags_on_market_links", async () => {
    // Production serves web/dist from the same origin: app routes get the app, share links get it with tags.
    const dir = mkdtempSync(join(tmpdir(), "web-"));
    writeFileSync(join(dir, "index.html"), "<!doctype html><html><head><title>Banter Markets</title></head><body><div id=root></div></body></html>");
    mkdirSync(join(dir, "assets"));
    writeFileSync(join(dir, "assets", "app.js"), "console.log(1)");
    const { db, close: c } = await createDb({ memory: true });
    const app = buildApp({ db, config: { ...loadConfig({ NODE_ENV: "test", WEB_ORIGIN: "https://banter.example" }), webDist: dir }, chain: testChain() });
    close = async () => (await app.close(), await c());
    expect((await app.inject({ method: "GET", url: "/assets/app.js" })).body).toBe("console.log(1)");
    for (const route of ["/", "/home", "/c/123", "/join/abc"]) {
      const res = await app.inject({ method: "GET", url: route });
      expect(res.statusCode, route).toBe(200);
      expect(res.body).toContain('<div id=root>');
    }
    const api = await app.inject({ method: "GET", url: "/api/nope" });
    expect(api.statusCode).toBe(404);
    expect(api.headers["content-type"]).toMatch(/json/); // API misses stay JSON
  });
});
