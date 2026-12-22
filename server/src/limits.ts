// How much one person, or one address, may ask of us in a stretch of time. Counted in memory: a
// restart forgives everyone, which is fine for keeping one person from drowning out the rest.
import { HttpError } from "./accounts/service.js";

const wait = (ms: number) => {
  const s = Math.max(1, Math.ceil(ms / 1000));
  return s < 90 ? `${s} seconds` : `${Math.ceil(s / 60)} minutes`;
};

export class Limits {
  private counts = new Map<string, { n: number; resetAt: number }>();
  constructor(private now: () => number = Date.now) {}

  /** Count one use. False when this key is over `max` for the current window. */
  allow(key: string, max: number, windowMs: number): boolean {
    const t = this.now();
    let c = this.counts.get(key);
    if (!c || t >= c.resetAt) {
      if (this.counts.size > 20_000) for (const [k, v] of this.counts) if (t >= v.resetAt) this.counts.delete(k);
      this.counts.set(key, (c = { n: 0, resetAt: t + windowMs }));
    }
    if (c.n >= max) return false;
    c.n++;
    return true;
  }

  /** The same, telling the user when to come back. */
  use(key: string, max: number, windowMs: number, what: string): void {
    if (this.allow(key, max, windowMs)) return;
    throw new HttpError(429, `That's too many ${what} at once. Try again in ${wait(this.counts.get(key)!.resetAt - this.now())}.`);
  }
}
