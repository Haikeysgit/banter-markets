// Being a light user of free football APIs: one request for the same thing at the same time, answers
// kept across restarts, and silence when a source tells us to stop.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { EspnProvider } from "../src/football/espn.js";
import { RateLimiter, SourceBlockedError, liveFetch } from "../src/football/http.js";

const URL_A = "https://example.test/a";
const URL_B = "https://example.test/b";

function setup(answer: (url: string) => Response, dir?: string, start = 1_000_000) {
  const clock = { t: start };
  const asked: string[] = [];
  const fetchFn = (async (u: string) => (asked.push(u), answer(u))) as unknown as typeof fetch;
  const get = liveFetch(new RateLimiter(1000, 1000), { fetchFn, now: () => clock.t, cacheDir: dir });
  return { get, asked, clock };
}
const ok = () => new Response(JSON.stringify({ n: 1 }));

describe("asking football sources", () => {
  it("the_same_question_at_the_same_time_is_asked_once", async () => {
    const t = setup(ok);
    const all = await Promise.all([t.get(URL_A), t.get(URL_A), t.get(URL_A)]);
    expect(all).toEqual([{ n: 1 }, { n: 1 }, { n: 1 }]);
    expect(t.asked).toHaveLength(1);
  });

  it("a_refusal_stops_all_requests_until_the_pause_ends", async () => {
    let refuse = true;
    const t = setup(() => (refuse ? new Response("", { status: 403 }) : ok()));
    await expect(t.get(URL_A)).rejects.toThrow(SourceBlockedError);
    await expect(t.get(URL_B)).rejects.toThrow(/paused/);
    expect(t.asked).toHaveLength(1); // the second never left the building
    refuse = false;
    t.clock.t += 15 * 60_000 + 1;
    expect(await t.get(URL_B)).toEqual({ n: 1 });
  });

  it("a_refusal_respects_retry_after", async () => {
    const t = setup(() => new Response("", { status: 429, headers: { "retry-after": "3600" } }));
    await expect(t.get(URL_A)).rejects.toThrow(SourceBlockedError);
    t.clock.t += 3_599_000;
    await expect(t.get(URL_A)).rejects.toThrow(/paused/);
    expect(t.asked).toHaveLength(1);
  });

  it("answers_survive_a_restart_until_they_expire", async () => {
    const dir = mkdtempSync(join(tmpdir(), "banter-http-"));
    await setup(ok, dir).get(URL_A, { ttlMs: 60_000 });
    const second = setup(ok, dir, 1_030_000); // restarted 30 seconds later
    expect(await second.get(URL_A, { ttlMs: 60_000 })).toEqual({ n: 1 });
    expect(second.asked).toHaveLength(0);
    second.clock.t += 31_000;
    await second.get(URL_A, { ttlMs: 60_000 });
    expect(second.asked).toHaveLength(1);
  });

  it("while_a_source_refuses_us_an_old_answer_beats_none_where_that_is_safe", async () => {
    let refuse = false;
    const t = setup(() => (refuse ? new Response("", { status: 403 }) : ok()));
    await t.get(URL_A, { ttlMs: 60_000 });
    refuse = true;
    t.clock.t += 120_000;
    expect(await t.get(URL_A, { ttlMs: 60_000, staleOk: true })).toEqual({ n: 1 }); // a fixture list
    await expect(t.get(URL_A, { ttlMs: 60_000 })).rejects.toThrow(SourceBlockedError); // settling money
    t.clock.t += 25 * 3_600_000;
    await expect(t.get(URL_A, { ttlMs: 60_000, staleOk: true })).rejects.toThrow(SourceBlockedError); // too old to trust
  });

  it("memory_holds_only_so_much", async () => {
    const big = JSON.stringify({ pad: "x".repeat(1000) });
    const clock = { t: 1 };
    const asked: string[] = [];
    const fetchFn = (async (u: string) => (asked.push(u), new Response(big))) as unknown as typeof fetch;
    const get = liveFetch(new RateLimiter(1000, 1000), { fetchFn, now: () => clock.t, memoryChars: 5_000 });
    for (let i = 0; i < 10; i++) await get(`https://example.test/${i}`);
    await get("https://example.test/9"); // recent: still here
    expect(asked).toHaveLength(10);
    await get("https://example.test/0"); // the oldest made room
    expect(asked).toHaveLength(11);
  });

  it("how_long_to_keep_an_answer_can_depend_on_the_answer", async () => {
    const t = setup(ok);
    const ttlMs = (d: { n: number }) => (d.n === 1 ? 600_000 : 0);
    await t.get(URL_A, { ttlMs });
    t.clock.t += 500_000;
    await t.get(URL_A, { ttlMs });
    expect(t.asked).toHaveLength(1);
  });
});

describe("ESPN match data is kept only once it can't change", () => {
  const summary = (status: string, date: string) => ({
    header: { competitions: [{ date, status: { type: { name: status } }, competitors: [
      { homeAway: "home", score: "1", team: { id: "1", displayName: "Arsenal" } },
      { homeAway: "away", score: "0", team: { id: "2", displayName: "Everton" } },
    ] }] },
  });
  async function ttlFor(data: object) {
    let ttl: unknown;
    await new EspnProvider(async (_u, o) => ((ttl = o?.ttlMs), data)).getFixture("eng.1:1");
    return typeof ttl === "function" ? ttl(data) : ttl;
  }
  const ago = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

  it("long_finished_matches_are_kept_for_days", async () => {
    expect(await ttlFor(summary("STATUS_FULL_TIME", ago(72)))).toBeGreaterThanOrEqual(24 * 3_600_000);
  });
  it("fresh_results_and_live_matches_are_not", async () => {
    // Settlement must see late corrections, so a result under two days old is re-read.
    expect(await ttlFor(summary("STATUS_FULL_TIME", ago(3)))).toBeLessThanOrEqual(60_000);
    expect(await ttlFor(summary("STATUS_IN_PROGRESS", ago(1)))).toBeLessThanOrEqual(60_000);
  });
});
