// What strangers and ex-members can see, how much one person can ask of us, and what production
// insists on.
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { BanterAI } from "../src/agent/behaviors.js";
import { faucetGrants, messages, users } from "../src/db/schema.js";
import { loadConfig } from "../src/config.js";
import { listMembers, listMessages, myCircles, postAgentMessage, postMessage } from "../src/circles/service.js";
import { joinDemo, prepareDemo, type DemoDeps } from "../src/demo/seed.js";
import { FakeChain } from "../src/e2e/fakeChain.js";
import { e2eFootball } from "../src/e2e/fixtures.js";
import { Limits } from "../src/limits.js";
import { Hub, type StreamEvent } from "../src/stream/hub.js";
import { ADDR_A, ADDR_B, register, testApp } from "./helpers.js";

let t: Awaited<ReturnType<typeof testApp>>;
beforeEach(async () => void (t = await testApp()));
afterEach(() => t.close());
const call = (cookie: string, method: "GET" | "POST" | "DELETE", url: string, payload?: object) => t.app.inject({ method, url: `/api${url}`, headers: { cookie }, payload });
const hub = () => (t.app as unknown as { hub: Hub }).hub;

describe("someone who is out of the circle is out", () => {
  async function pair() {
    const owner = await register(t.app, "tunde", ADDR_A);
    const guest = await register(t.app, "ada", ADDR_B);
    const circle = (await call(owner.cookie, "POST", "/circles", { name: "Yaba Ballers" })).json();
    await call(guest.cookie, "POST", "/circles/join", { inviteCode: circle.inviteCode });
    const guestId = guest.res.json().user.id as string;
    const heard: StreamEvent[] = [];
    hub().subscribe(["global", `circle:${circle.id}`], undefined, (e) => heard.push(e), { userId: guestId });
    return { owner, guest, circle, guestId, heard };
  }

  it("a_removed_member_stops_hearing_the_chat_and_the_old_link_dies", async () => {
    const p = await pair();
    await call(p.owner.cookie, "DELETE", `/circles/${p.circle.id}/members/${p.guestId}`);
    await call(p.owner.cookie, "POST", `/circles/${p.circle.id}/messages`, { body: "now we can talk" });
    expect(p.heard.map((e) => e.type)).toEqual(["left"]); // told once, and nothing after
    expect((await call(p.guest.cookie, "POST", "/circles/join", { inviteCode: p.circle.inviteCode })).statusCode).toBe(404);
    const [mine] = (await call(p.owner.cookie, "GET", "/circles")).json().circles;
    expect(mine.inviteCode).not.toBe(p.circle.inviteCode); // the owner has a new link to share
  });

  it("leaving_ends_it_too_but_the_link_still_works", async () => {
    const p = await pair();
    await call(p.guest.cookie, "POST", `/circles/${p.circle.id}/leave`);
    await call(p.owner.cookie, "POST", `/circles/${p.circle.id}/messages`, { body: "gone?" });
    expect(p.heard.map((e) => e.type)).toEqual(["left"]);
    expect((await call(p.guest.cookie, "POST", "/circles/join", { inviteCode: p.circle.inviteCode })).statusCode).toBe(200);
  });

  it("logging_out_ends_the_live_connection", async () => {
    const p = await pair();
    let ended = false;
    hub().subscribe(["global"], undefined, () => {}, { userId: p.guestId, end: () => (ended = true) });
    await call(p.guest.cookie, "POST", "/accounts/logout");
    expect(ended).toBe(true);
  });
});

describe("messages for one person only", () => {
  it("reach_only_that_person_live_and_on_reconnect", () => {
    const h = new Hub("b");
    const got: Record<string, unknown[]> = { ada: [], bola: [], anon: [] };
    h.subscribe(["circle:1"], undefined, (e) => got.ada.push(e.data), { userId: "ada" });
    h.subscribe(["circle:1"], undefined, (e) => got.bola.push(e.data), { userId: "bola" });
    h.subscribe(["circle:1"], undefined, (e) => got.anon.push(e.data));
    const first = h.publish("circle:1", { type: "message", data: "all" });
    h.publish("circle:1", { type: "message", data: "for ada", to: "ada" });
    expect(got).toEqual({ ada: ["all", "for ada"], bola: ["all"], anon: ["all"] });
    expect(h.subscribe(["circle:1"], first.id, () => {}, { userId: "ada" }).replay.map((e) => e.data)).toEqual(["for ada"]);
    expect(h.subscribe(["circle:1"], first.id, () => {}, { userId: "bola" }).replay).toEqual([]);
  });
});

describe("the shared demo circle", () => {
  async function demo() {
    const h = new Hub();
    const chain = new FakeChain(t.db, h);
    const deps: DemoDeps = {
      db: t.db,
      hub: h,
      chain,
      accounts: chain.accounts(),
      resolver: chain.resolverChain(),
      houseAddress: "GBE3MF3N3HYENPEAEBRYK3DXUQUAV6WIMSW6EQZNQWVZ64W6GV6U435D",
      draft: e2eFootball(new Date()),
      replayDir: "../fixtures/replay",
      seed: "test-seed",
      now: () => new Date(),
      log: () => {},
    };
    const judge = async (handle: string) => (await t.db.insert(users).values({ handle, accountAddress: `C${handle}`, signerKind: "demo" }).returning())[0];
    return { hub: h, chain, deps, one: await judge("judge1"), two: await judge("judge2") };
  }

  it("one_visitor_never_sees_what_another_wrote", async () => {
    const d = await demo();
    const circleId = await prepareDemo(d.deps);
    await joinDemo(d.deps, d.one);
    await joinDemo(d.deps, d.two);
    const said = await postMessage(t.db, d.hub, d.one.id, circleId, "something rude", new Date());
    const ai = new BanterAI({ db: t.db, hub: d.hub, draft: d.deps.draft, chain: d.chain, now: () => new Date() });
    await ai.onMessage({ id: said.id, circleId, authorId: d.one.id, kind: "text", body: "@BanterAI hello" });
    const bodies = async (id: string) => (await listMessages(t.db, id, circleId, undefined, 50)).map((m) => m.body);
    const one = await bodies(d.one.id);
    const two = await bodies(d.two.id);
    expect(one).toContain("something rude");
    expect(two).not.toContain("something rude");
    expect(one.length).toBe(two.length + 2); // their message and BanterAI's answer to it
    expect((await myCircles(t.db, d.two.id, new Date()))[0].lastMessage?.body).toBe(two[0]);
    // Nor who else is looking around: the friends and themselves.
    const members = await listMembers(t.db, d.two.id, circleId);
    expect(members).toHaveLength(6);
    expect(members.map((m) => m.handle)).not.toContain("judge1");
    expect((await myCircles(t.db, d.two.id, new Date()))[0].members).toBe(6);
  });

  it("opens_even_when_the_football_data_is_down", async () => {
    const d = await demo();
    d.deps.draft = { ...d.deps.draft, espn: { ...d.deps.draft.espn, getFixtures: async () => Promise.reject(new Error("ESPN refused us")) } as never };
    const { circleId } = await joinDemo(d.deps, d.one);
    expect((await listMessages(t.db, d.one.id, circleId, undefined, 50)).length).toBeGreaterThanOrEqual(4);
  });
});

describe("how much one person can ask of us", () => {
  it("limits_reset_and_say_how_long_to_wait", () => {
    let now = 0;
    const l = new Limits(() => now);
    for (let i = 0; i < 3; i++) l.use("chat:u1", 3, 60_000, "messages");
    now = 45_000;
    expect(() => l.use("chat:u1", 3, 60_000, "messages")).toThrow(/Try again in 15 seconds/);
    expect(() => l.use("chat:u2", 3, 60_000, "messages")).not.toThrow();
    now = 60_000;
    expect(() => l.use("chat:u1", 3, 60_000, "messages")).not.toThrow();
  });

  it("nobody_can_flood_a_circle", async () => {
    const owner = await register(t.app, "tunde", ADDR_A);
    const circle = (await call(owner.cookie, "POST", "/circles", { name: "Yaba Ballers" })).json();
    const codes: number[] = [];
    for (let i = 0; i < 32; i++) codes.push((await call(owner.cookie, "POST", `/circles/${circle.id}/messages`, { body: `m${i}` })).statusCode);
    expect(codes.filter((c) => c === 201)).toHaveLength(30);
    expect(codes.at(-1)).toBe(429);
    expect(await t.db.select().from(messages)).toHaveLength(30);
  });
});

describe("accounts", () => {
  it("nobody_can_pose_as_banterai_or_a_demo_friend", async () => {
    for (const h of ["banterai", "BanterAI", "banter_ai", "admin", "tunde_demo", "support"]) {
      const { res } = await register(t.app, h, ADDR_A);
      expect(res.statusCode, h).toBe(409);
    }
  });

  it("a_top_up_that_never_went_out_does_not_cost_the_day", async () => {
    const me = await register(t.app, "tunde", ADDR_A);
    // The server stopped between writing today's grant and sending the money.
    await t.db.update(faucetGrants).set({ txHash: null }).where(eq(faucetGrants.userId, me.res.json().user.id));
    expect((await call(me.cookie, "POST", "/faucet")).statusCode).toBe(429); // it may still be on its way
    t.clock.now = new Date(t.clock.now.getTime() + 3 * 60_000);
    expect((await call(me.cookie, "GET", "/me")).json().faucetNextAt).toBeNull();
    expect((await call(me.cookie, "POST", "/faucet")).statusCode).toBe(200);
  });

  it("a_malformed_request_is_the_senders_mistake_not_ours", async () => {
    const res = await t.app.inject({ method: "POST", url: "/api/accounts/register", headers: { "content-type": "application/json" }, payload: "{nope" });
    expect(res.statusCode).toBe(400);
  });
});

describe("production settings", () => {
  const env = { NODE_ENV: "production", DATABASE_URL: "postgres://x", BANTER_KEYS: "{}" };
  it("refuses_to_start_without_its_real_address", () => {
    // Passkeys are tied to the address: starting with the wrong one would strand every account.
    expect(() => loadConfig(env)).toThrow(/WEB_ORIGIN/);
    expect(() => loadConfig({ ...env, WEB_ORIGIN: "http://banter.example.com" })).toThrow(/https/);
    expect(loadConfig({ ...env, WEB_ORIGIN: "https://banter.example.com" }).rpId).toBe("banter.example.com");
    expect(loadConfig({ ...env, WEB_ORIGIN: "http://localhost:8787" }).rpId).toBe("localhost"); // trying the image out
  });
});

it("agent_messages_in_ordinary_circles_are_for_everyone", async () => {
  const owner = await register(t.app, "tunde", ADDR_A);
  const guest = await register(t.app, "ada", ADDR_B);
  const circle = (await call(owner.cookie, "POST", "/circles", { name: "Yaba Ballers" })).json();
  await call(guest.cookie, "POST", "/circles/join", { inviteCode: circle.inviteCode });
  await call(owner.cookie, "POST", `/circles/${circle.id}/messages`, { body: "hi" });
  await postAgentMessage(t.db, hub(), circle.id, "hello all", new Date());
  expect((await call(guest.cookie, "GET", `/circles/${circle.id}/messages`)).json().messages.map((m: { body: string }) => m.body)).toEqual(["hello all", "hi"]);
});
