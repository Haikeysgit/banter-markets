import { afterEach, describe, expect, it, vi } from "vitest";

import { UnsureError, settle } from "./settle";

const signed = { signedAuth: ["S"], invocation: "I" };
const fast = { retryMs: 1, giveUpMs: 60 };
type R = { id: string; hash: string | null; shares: string | null };
const follow = (onAccepted?: (r: R) => void) => settle<R>("/bets/submit", signed, { check: (id) => `/bets/${id}`, done: (r) => r.shares !== null, onAccepted }, fast);

/** Answers each request in turn; the last answer repeats. */
function server(...answers: (() => Response | Promise<Response>)[]) {
  const calls: { path: string; body?: string }[] = [];
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    calls.push({ path, body: init?.body as string | undefined });
    return answers[Math.min(calls.length, answers.length) - 1]();
  });
  return calls;
}
const json = (body: object, status = 200) => () => new Response(JSON.stringify(body), { status });
const dropped = () => {
  throw new TypeError("Failed to fetch");
};
afterEach(() => vi.unstubAllGlobals());

describe("following a signed bet", () => {
  it("a_lost_reply_resends_the_very_same_signature", async () => {
    const calls = server(dropped, () => new Response("Bad gateway", { status: 502 }), json({ id: "b1", hash: "h", shares: "19" }));
    expect((await follow()).shares).toBe("19");
    expect(calls.map((c) => c.path)).toEqual(["/api/bets/submit", "/api/bets/submit", "/api/bets/submit"]);
    expect(new Set(calls.map((c) => c.body)).size).toBe(1);
  });

  it("once_we_have_its_number_it_only_asks", async () => {
    const seen: (string | null)[] = [];
    const calls = server(json({ id: "b1", hash: null, shares: null }), json({ id: "b1", hash: "h", shares: null }), dropped, json({ id: "b1", hash: "h", shares: "19" }));
    await follow((r) => seen.push(r.hash));
    expect(calls.map((c) => c.path)).toEqual(["/api/bets/submit", "/api/bets/b1", "/api/bets/b1", "/api/bets/b1"]);
    expect(seen).toEqual(["h"]); // "Bet placed" is said once, and only when Stellar has it
  });

  it("a_clear_no_is_passed_on_at_once", async () => {
    const calls = server(json({ error: "This market closed at kickoff." }, 409));
    await expect(follow()).rejects.toThrow("This market closed at kickoff.");
    expect(calls).toHaveLength(1);
  });

  it("silence_is_unsure_never_a_failure", async () => {
    server(dropped);
    await expect(follow()).rejects.toBeInstanceOf(UnsureError);
  });
});
