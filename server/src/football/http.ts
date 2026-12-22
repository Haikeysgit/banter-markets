// Live fetching for unofficial football APIs: a token bucket per provider so we never hammer them,
// and a small cache so repeated reads (every bettor viewing one match) cost one request.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { FetchJson } from "./types.js";

export class RateLimiter {
  private tokens: number;
  private last: number;
  constructor(
    private perSecond: number,
    private burst: number,
    private now: () => number = Date.now,
    private sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {
    this.tokens = burst;
    this.last = now();
  }

  private refill() {
    const t = this.now();
    this.tokens = Math.min(this.burst, this.tokens + ((t - this.last) / 1000) * this.perSecond);
    this.last = t;
  }

  async acquire(): Promise<void> {
    for (;;) {
      this.refill();
      if (this.tokens >= 1) {
        this.tokens -= 1;
        return;
      }
      await this.sleep(Math.ceil(((1 - this.tokens) / this.perSecond) * 1000));
    }
  }
}

/** The source told us to stop (403 or 429). We leave it alone until the pause ends. */
export class SourceBlockedError extends Error {}

/** How long to leave a source alone when it refuses us without saying for how long. */
const PAUSE_MS = 15 * 60_000;
/** Kept answers older than this are deleted at startup. */
const KEEP_MS = 7 * 86_400_000;

type Entry = { url: string; at: number; data: unknown };
export type LiveFetchOpts = {
  fetchFn?: typeof fetch;
  now?: () => number;
  /** Keep answers here so a restart doesn't ask for everything again. */
  cacheDir?: string;
};

/**
 * HTTP JSON for free, unofficial APIs, as light on them as we can be: a rate limit, one request
 * for the same URL asked at the same time, a cache that survives restarts, and a full stop when
 * the source refuses us. 404 means "no data".
 */
export function liveFetch(limiter: RateLimiter, o: LiveFetchOpts = {}): FetchJson {
  const { fetchFn = fetch, now = Date.now, cacheDir } = o;
  const cache = new Map<string, Entry>();
  const asking = new Map<string, Promise<unknown>>();
  let pausedUntil = 0;

  const fileFor = (url: string) => join(cacheDir!, `${createHash("sha256").update(url).digest("hex").slice(0, 32)}.json`);
  if (cacheDir) {
    mkdirSync(cacheDir, { recursive: true });
    for (const f of readdirSync(cacheDir)) {
      const file = join(cacheDir, f);
      if (f.endsWith(".json") && Date.now() - statSync(file).mtimeMs > KEEP_MS) rmSync(file, { force: true });
    }
  }
  const saved = (url: string): Entry | undefined => {
    const hit = cache.get(url);
    if (hit || !cacheDir) return hit;
    try {
      const e = JSON.parse(readFileSync(fileFor(url), "utf8")) as Entry;
      if (e.url !== url || typeof e.at !== "number") return undefined;
      cache.set(url, e);
      return e;
    } catch {
      return undefined; // never kept, or cut off mid-write: ask again
    }
  };
  const checkPause = (url: string) => {
    if (now() < pausedUntil) throw new SourceBlockedError(`${new URL(url).host} refused us; paused until ${new Date(pausedUntil).toISOString()}`);
  };

  async function ask(url: string): Promise<unknown> {
    checkPause(url);
    await limiter.acquire();
    checkPause(url); // refused while this one waited its turn
    const res = await fetchFn(url, { headers: { "user-agent": "Mozilla/5.0 (BanterMarkets)" } });
    if (res.status === 404) return undefined;
    if (res.status === 403 || res.status === 429) {
      const secs = Number(res.headers.get("retry-after"));
      pausedUntil = now() + (secs > 0 ? secs * 1000 : PAUSE_MS);
      throw new SourceBlockedError(`${res.status} from ${new URL(url).host}; pausing until ${new Date(pausedUntil).toISOString()}`);
    }
    if (!res.ok) throw new Error(`${res.status} from ${new URL(url).host}`);
    const e: Entry = { url, at: now(), data: await res.json() };
    cache.set(url, e);
    if (cacheDir) await writeFile(fileFor(url), JSON.stringify(e)).catch(() => {}); // a full disk only costs a repeat request
    return e.data;
  }

  return async (url, opts) => {
    const hit = saved(url);
    if (hit) {
      const ttl = typeof opts?.ttlMs === "function" ? opts.ttlMs(hit.data) : (opts?.ttlMs ?? 60_000);
      if (now() - hit.at < ttl) return hit.data;
    }
    let p = asking.get(url);
    if (!p) {
      p = ask(url).finally(() => asking.delete(url));
      asking.set(url, p);
    }
    return p;
  };
}
