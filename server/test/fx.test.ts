import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";

import { createDb } from "../src/db/client.js";
import { FxWorker, bybitRate, okxRate, type HttpJson } from "../src/fx/worker.js";
import { Hub, type StreamEvent } from "../src/stream/hub.js";
import { register, testApp } from "./helpers.js";

// Real order books recorded in spike S3 (docs/spikes/S3.md).
const rec = (f: string) => JSON.parse(readFileSync(new URL(`../../fixtures/rates/${f}`, import.meta.url), "utf8"));
const BYBIT_BUY = rec("bybit-p2p-usdt-ngn-side1.json");
const BYBIT_SELL = rec("bybit-p2p-usdt-ngn-side0.json");
const OKX = rec("okx-p2p-usdt-ngn-sell.json");

const HOUR = 3_600_000;

/** Answers like the live APIs; flip `bybitDown`/`okxDown` to simulate outages. */
function sources() {
  const s = { bybitDown: false, okxDown: false, calls: 0 };
  const http: HttpJson = async (url, init) => {
    s.calls++;
    if (url.includes("bybit")) {
      if (s.bybitDown) throw new Error("bybit 503");
      return JSON.parse(String(init?.body)).side === "1" ? BYBIT_BUY : BYBIT_SELL;
    }
    if (url.includes("okx")) {
      if (s.okxDown) throw new Error("okx 503");
      return OKX;
    }
    throw new Error(`unexpected ${url}`);
  };
  return Object.assign(s, { http });
}

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

async function setup() {
  const made = await createDb({ memory: true });
  close = made.close;
  const hub = new Hub();
  const events: StreamEvent[] = [];
  hub.subscribe(["global"], undefined, (e) => events.push(e));
  const src = sources();
  const clock = { now: new Date("2026-12-21T12:00:00Z") };
  const fx = new FxWorker({ db: made.db, hub, http: src.http, now: () => clock.now });
  return { db: made.db, hub, events, src, clock, fx };
}

describe("street-rate naira estimate", () => {
  it("parses_recorded_source_response", async () => {
    const t = sources();
    // Bybit: midpoint of the median of the top 10 ads on each side (1,499.95 and 1,514.44).
    expect(await bybitRate(t.http)).toBe(1507.2);
    // OKX: median of the top 10 sell ads.
    expect(await okxRate(t.http)).toBe(1510);
  });

  it("refresh_stores_and_publishes_the_rate", async () => {
    const t = await setup();
    await t.fx.refresh();
    expect(await t.fx.current()).toEqual({ ngnPerUsd: 1507.2, source: "Bybit P2P", fetchedAt: "2026-12-21T12:00:00.000Z" });
    expect(t.events.map((e) => e.type)).toEqual(["fx"]);
    expect(t.events[0].data).toMatchObject({ ngnPerUsd: 1507.2, source: "Bybit P2P" });
  });

  it("falls_back_to_okx_when_bybit_fails", async () => {
    const t = await setup();
    t.src.bybitDown = true;
    await t.fx.refresh();
    expect(await t.fx.current()).toMatchObject({ ngnPerUsd: 1510, source: "OKX P2P" });
  });

  it("keeps_last_good_rate_on_failure_within_6h", async () => {
    const t = await setup();
    await t.fx.refresh();
    t.src.bybitDown = t.src.okxDown = true;
    t.clock.now = new Date(t.clock.now.getTime() + 5 * HOUR);
    await t.fx.refresh();
    expect(await t.fx.current()).toEqual({ ngnPerUsd: 1507.2, source: "Bybit P2P", fetchedAt: "2026-12-21T12:00:00.000Z" });
  });

  it("hidden_after_6h_without_success", async () => {
    const t = await setup();
    expect(await t.fx.current()).toEqual({ hidden: true }); // never fetched
    await t.fx.refresh();
    t.src.bybitDown = t.src.okxDown = true;
    t.clock.now = new Date(t.clock.now.getTime() + 6 * HOUR + 1000);
    await t.fx.refresh();
    expect(await t.fx.current()).toEqual({ hidden: true }); // never stale
  });

  it("nonsense_prices_are_rejected", async () => {
    // A broken or spoofed order book must not put a wild naira figure on every screen.
    const junk: HttpJson = async (url) => (url.includes("bybit") ? { result: { items: [{ price: "0" }, { price: "abc" }] } } : { data: { sell: [{ price: "999999" }] } });
    await expect(bybitRate(junk)).resolves.toBeUndefined();
    await expect(okxRate(junk)).resolves.toBeUndefined();
    const t = await setup();
    const fx = new FxWorker({ db: t.db, hub: t.hub, http: junk, now: () => t.clock.now });
    await fx.refresh();
    expect(await fx.current()).toEqual({ hidden: true });
  });

  it("implausible_prices_are_rejected_even_when_plentiful", async () => {
    const many = (price: string) => Array.from({ length: 10 }, () => ({ price }));
    await expect(bybitRate(async () => ({ result: { items: many("0.5") } }))).resolves.toBeUndefined();
    await expect(okxRate(async () => ({ data: { sell: many("999999") } }))).resolves.toBeUndefined();
  });

  it("too_few_ads_is_no_rate", async () => {
    await expect(okxRate(async () => ({ data: { sell: [{ price: "1500" }, { price: "1501" }] } }))).resolves.toBeUndefined();
    await expect(okxRate(async () => ({ data: { sell: [{ price: "1500" }, { price: "1501" }, { price: "1502" }] } }))).resolves.toBe(1501);
  });

  it("junk_from_bybit_falls_back_to_okx", async () => {
    const t = await setup();
    const http: HttpJson = async (url) => (url.includes("bybit") ? { result: { items: [] } } : OKX);
    const fx = new FxWorker({ db: t.db, hub: t.hub, http, now: () => t.clock.now });
    await fx.refresh();
    expect(await fx.current()).toMatchObject({ ngnPerUsd: 1510, source: "OKX P2P" });
  });

  it("api_returns_the_rate_or_hidden", async () => {
    const app = await testApp();
    close = app.close;
    const me = await register(app.app, "ada", "CDLYDOUB36KJTKQ4E7YIZIIYQGJGVYD77FZAHC6BKCJPUV2SNS22BWKH");
    const res = await app.app.inject({ method: "GET", url: "/api/fx", headers: { cookie: me.cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ hidden: true });
  });
});
