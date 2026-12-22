// Following a signed bet or withdrawal to its final word. One signature can only ever move money
// once, so when a reply gets lost the safe thing is to send the very same one again. Making a new
// one is what could charge someone twice, so nothing here does that.
import { ApiError, api } from "./api";

export type Signed = { signedAuth: string[]; invocation: string };
type Reply = { id: string; hash: string | null };

/** We don't know yet whether it went through. */
export class UnsureError extends Error {}

export type Timing = { retryMs: number; giveUpMs: number };
const TIMING: Timing = { retryMs: 2_000, giveUpMs: 90_000 };

/** No clear answer from our server: the connection dropped, or something between us failed. */
const lost = (e: unknown) => !(e instanceof ApiError) || !e.answered || e.status === 500;

export async function settle<T extends Reply>(
  path: string,
  signed: Signed,
  o: { check: (id: string) => string; done: (r: T) => boolean; onAccepted?: (r: T) => void },
  timing: Timing = TIMING,
): Promise<T> {
  const until = Date.now() + timing.giveUpMs;
  let last: T | undefined;
  for (;;) {
    try {
      const r: T = last ? await api<T>(o.check(last.id)) : await api<T>(path, { body: signed });
      if (o.done(r)) return r;
      if (r.hash && !last?.hash) o.onAccepted?.(r);
      last = r;
    } catch (e) {
      if (!lost(e)) throw e;
    }
    if (Date.now() >= until) throw new UnsureError("No answer yet.");
    await new Promise((r) => setTimeout(r, timing.retryMs));
  }
}
