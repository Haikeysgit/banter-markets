// Street (parallel market) USD/NGN rate for the naira estimate next to every dollar amount
// (spec, "Naira estimate"; source chosen in docs/spikes/S3.md). Bybit P2P first, OKX P2P if Bybit
// fails. Refreshed every 30 minutes; if no source has answered for 6 hours the estimate is hidden,
// never shown stale. The official-rate fallback from the spike is not used: the app promises the
// street rate or nothing.
import { desc } from "drizzle-orm";

import type { Db } from "../db/client.js";
import { fxRates } from "../db/schema.js";
import type { Hub } from "../stream/hub.js";

export const REFRESH_MS = 30 * 60_000;
export const HIDE_AFTER_MS = 6 * 60 * 60_000;

/** JSON over HTTP; throws on network or HTTP errors. */
export type HttpJson = (url: string, init?: RequestInit) => Promise<any>;

export const liveHttp: HttpJson = async (url, init) => {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return res.json();
};

/** Prices the street could plausibly quote; anything else is a broken or spoofed book. */
const PLAUSIBLE = (p: number) => Number.isFinite(p) && p > 100 && p < 100_000;
const MIN_ADS = 3;

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Median of the top 10 plausible ad prices, or undefined with too few. */
function bookMedian(items: unknown): number | undefined {
  if (!Array.isArray(items)) return undefined;
  const prices = items.slice(0, 10).map((x) => Number((x as { price?: unknown })?.price)).filter(PLAUSIBLE);
  return prices.length >= MIN_ADS ? median(prices) : undefined;
}

const cents = (n: number) => Math.round(n * 100) / 100;

const BYBIT = "https://api2.bybit.com/fiat/otc/item/online";
const bybitBody = (side: "0" | "1") =>
  JSON.stringify({ tokenId: "USDT", currencyId: "NGN", side, size: "10", page: "1", amount: "", authMaker: false, canTrade: false });

/** Midpoint of the median prices on Bybit's two P2P sides. */
export async function bybitRate(http: HttpJson): Promise<number | undefined> {
  const [a, b] = await Promise.all(
    (["1", "0"] as const).map((side) => http(BYBIT, { method: "POST", headers: { "content-type": "application/json" }, body: bybitBody(side) })),
  );
  const x = bookMedian(a?.result?.items);
  const y = bookMedian(b?.result?.items);
  if (x === undefined || y === undefined) return undefined;
  // The two sides of one market sit within a few percent; far apart means the data is wrong.
  if (Math.abs(x - y) / Math.min(x, y) > 0.2) return undefined;
  return cents((x + y) / 2);
}

/** Median price of OKX's P2P sell ads. */
export async function okxRate(http: HttpJson): Promise<number | undefined> {
  const j = await http("https://www.okx.com/v3/c2c/tradingOrders/books?quoteCurrency=NGN&baseCurrency=USDT&side=sell&paymentMethod=all&userType=all");
  const m = bookMedian(j?.data?.sell);
  return m === undefined ? undefined : cents(m);
}

const SOURCES: { name: string; read: (http: HttpJson) => Promise<number | undefined> }[] = [
  { name: "Bybit P2P", read: bybitRate },
  { name: "OKX P2P", read: okxRate },
];

export type FxView = { ngnPerUsd: number; source: string; fetchedAt: string } | { hidden: true };

/** The latest good rate, or hidden when there is none from the last 6 hours. */
export async function currentRate(db: Db, now: Date): Promise<FxView> {
  const [r] = await db.select().from(fxRates).orderBy(desc(fxRates.fetchedAt)).limit(1);
  if (!r || now.getTime() - r.fetchedAt.getTime() > HIDE_AFTER_MS) return { hidden: true };
  return { ngnPerUsd: Number(r.ngnPerUsd), source: r.source, fetchedAt: r.fetchedAt.toISOString() };
}

export class FxWorker {
  private timer?: NodeJS.Timeout;

  constructor(private d: { db: Db; hub: Hub; http?: HttpJson; now: () => Date; log?: (msg: string, err?: unknown) => void }) {}

  /** Ask each source in turn; store and announce the first good rate. A total failure keeps the last one. */
  async refresh(): Promise<void> {
    const http = this.d.http ?? liveHttp;
    for (const s of SOURCES) {
      let rate: number | undefined;
      try {
        rate = await s.read(http);
      } catch (e) {
        (this.d.log ?? console.error)(`${s.name} rate failed`, e);
        continue;
      }
      if (rate === undefined) continue;
      const fetchedAt = this.d.now();
      await this.d.db.insert(fxRates).values({ source: s.name, ngnPerUsd: rate.toFixed(4), fetchedAt });
      this.d.hub.publish("global", { type: "fx", data: { ngnPerUsd: rate, source: s.name, fetchedAt: fetchedAt.toISOString() } });
      return;
    }
  }

  current(): Promise<FxView> {
    return currentRate(this.d.db, this.d.now());
  }

  start(everyMs = REFRESH_MS) {
    void this.refresh();
    this.timer = setInterval(() => void this.refresh().catch((e) => (this.d.log ?? console.error)("fx refresh failed", e)), everyMs);
  }

  stop() {
    clearInterval(this.timer);
  }
}
