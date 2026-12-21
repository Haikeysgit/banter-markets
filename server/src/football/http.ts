// Live fetching for unofficial football APIs: a token bucket per provider so we never hammer them,
// and a small cache so repeated reads (every bettor viewing one match) cost one request.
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

/** HTTP JSON with a rate limit and a TTL cache keyed by URL. 404 means "no data". */
export function liveFetch(limiter: RateLimiter, defaultTtlMs = 60_000): FetchJson {
  const cache = new Map<string, { at: number; data: unknown }>();
  return async (url, opts) => {
    const ttl = opts?.ttlMs ?? defaultTtlMs;
    const hit = cache.get(url);
    if (hit && Date.now() - hit.at < ttl) return hit.data;
    await limiter.acquire();
    const res = await fetch(url, { headers: { "user-agent": "Mozilla/5.0 (BanterMarkets)" } });
    if (res.status === 404) return undefined;
    if (!res.ok) throw new Error(`${res.status} from ${new URL(url).host}`);
    const data = await res.json();
    cache.set(url, { at: Date.now(), data });
    return data;
  };
}
