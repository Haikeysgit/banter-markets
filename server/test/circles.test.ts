import { StrKey } from "@stellar/stellar-sdk";
import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";

import { register, testApp } from "./helpers.js";

const addr = () => StrKey.encodeContract(randomBytes(32));
let t: Awaited<ReturnType<typeof testApp>> | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
});

async function makeCircle(name = "Yaba Ballers") {
  t = await testApp();
  const owner = await register(t.app, "tunde", addr());
  const res = await t.app.inject({ method: "POST", url: "/api/circles", headers: { cookie: owner.cookie }, payload: { name } });
  return { app: t.app, owner, circle: res.json(), res };
}

describe("circles", () => {
  it("create_circle_returns_invite_code_and_rejects_bad_names", async () => {
    const { app, owner, circle, res } = await makeCircle();
    expect(res.statusCode).toBe(201);
    expect(circle.inviteCode).toMatch(/^[A-Za-z0-9]{10}$/);
    const post = (name: string) => app.inject({ method: "POST", url: "/api/circles", headers: { cookie: owner.cookie }, payload: { name } });
    expect((await post("ab")).statusCode).toBe(400);
    expect((await post("x".repeat(41))).statusCode).toBe(400);
    expect((await post("yaba ballers")).statusCode).toBe(409); // same owner, same name
  });

  it("join_rejects_51st_member", async () => {
    const { app, circle } = await makeCircle();
    for (let i = 0; i < 49; i++) {
      const m = await register(app, `member${i}`, addr());
      const r = await app.inject({ method: "POST", url: "/api/circles/join", headers: { cookie: m.cookie }, payload: { inviteCode: circle.inviteCode } });
      expect(r.statusCode).toBe(200);
    }
    const extra = await register(app, "member_late", addr());
    const full = await app.inject({ method: "POST", url: "/api/circles/join", headers: { cookie: extra.cookie }, payload: { inviteCode: circle.inviteCode } });
    expect(full.statusCode).toBe(409);
  });

  it("join_twice_is_harmless_and_bad_code_is_404", async () => {
    const { app, circle } = await makeCircle();
    const ada = await register(app, "ada", addr());
    const join = (inviteCode: string) => app.inject({ method: "POST", url: "/api/circles/join", headers: { cookie: ada.cookie }, payload: { inviteCode } });
    expect((await join(circle.inviteCode)).statusCode).toBe(200);
    expect((await join(circle.inviteCode)).statusCode).toBe(200);
    expect((await join("nope123456")).statusCode).toBe(404);
  });

  it("only_owner_removes_members", async () => {
    const { app, owner, circle } = await makeCircle();
    const ada = await register(app, "ada", addr());
    const kemi = await register(app, "kemi", addr());
    for (const m of [ada, kemi]) {
      await app.inject({ method: "POST", url: "/api/circles/join", headers: { cookie: m.cookie }, payload: { inviteCode: circle.inviteCode } });
    }
    const kemiId = (await app.inject({ method: "GET", url: "/api/me", headers: { cookie: kemi.cookie } })).json().user.id;
    const byMember = await app.inject({ method: "DELETE", url: `/api/circles/${circle.id}/members/${kemiId}`, headers: { cookie: ada.cookie } });
    expect(byMember.statusCode).toBe(403);
    const byOwner = await app.inject({ method: "DELETE", url: `/api/circles/${circle.id}/members/${kemiId}`, headers: { cookie: owner.cookie } });
    expect(byOwner.statusCode).toBe(204);
    const read = await app.inject({ method: "GET", url: `/api/circles/${circle.id}/messages`, headers: { cookie: kemi.cookie } });
    expect(read.statusCode).toBe(403); // removed members lose access
  });

  it("non_member_cannot_read_messages", async () => {
    const { app, circle } = await makeCircle();
    const stranger = await register(app, "stranger", addr());
    const res = await app.inject({ method: "GET", url: `/api/circles/${circle.id}/messages`, headers: { cookie: stranger.cookie } });
    expect(res.statusCode).toBe(403);
    const post = await app.inject({ method: "POST", url: `/api/circles/${circle.id}/messages`, headers: { cookie: stranger.cookie }, payload: { body: "hi" } });
    expect(post.statusCode).toBe(403);
  });

  it("message_post_publishes_to_circle_channel", async () => {
    const { app, owner, circle } = await makeCircle();
    const seen: any[] = [];
    (app as any).hub.subscribe([`circle:${circle.id}`], undefined, (e: any) => seen.push(e));
    const res = await app.inject({ method: "POST", url: `/api/circles/${circle.id}/messages`, headers: { cookie: owner.cookie }, payload: { body: "Saka scores Saturday" } });
    expect(res.statusCode).toBe(201);
    expect(seen).toHaveLength(1);
    expect(seen[0].type).toBe("message");
    expect(seen[0].data).toMatchObject({ body: "Saka scores Saturday", kind: "text", author: { handle: "tunde" } });
  });

  it("members_list_is_for_members_only", async () => {
    const { app, owner, circle } = await makeCircle();
    const ada = await register(app, "ada", addr());
    await app.inject({ method: "POST", url: "/api/circles/join", headers: { cookie: ada.cookie }, payload: { inviteCode: circle.inviteCode } });
    const res = await app.inject({ method: "GET", url: `/api/circles/${circle.id}/members`, headers: { cookie: ada.cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.json().members.map((m: any) => [m.handle, m.role])).toEqual([["tunde", "owner"], ["ada", "member"]]);
    const stranger = await register(app, "stranger", addr());
    expect((await app.inject({ method: "GET", url: `/api/circles/${circle.id}/members`, headers: { cookie: stranger.cookie } })).statusCode).toBe(403);
    expect(owner.cookie).not.toBe("");
  });

  it("leaving_hands_ownership_to_the_longest_member", async () => {
    const { app, owner, circle } = await makeCircle();
    const ada = await register(app, "ada", addr());
    await app.inject({ method: "POST", url: "/api/circles/join", headers: { cookie: ada.cookie }, payload: { inviteCode: circle.inviteCode } });
    expect((await app.inject({ method: "POST", url: `/api/circles/${circle.id}/leave`, headers: { cookie: owner.cookie } })).statusCode).toBe(204);
    const res = await app.inject({ method: "GET", url: `/api/circles/${circle.id}/members`, headers: { cookie: ada.cookie } });
    expect(res.json().members.map((m: any) => [m.handle, m.role])).toEqual([["ada", "owner"]]);
    // Gone means gone: no reading the chat afterwards.
    expect((await app.inject({ method: "GET", url: `/api/circles/${circle.id}/messages`, headers: { cookie: owner.cookie } })).statusCode).toBe(403);
    // Leaving twice is a clear error, not a crash.
    expect((await app.inject({ method: "POST", url: `/api/circles/${circle.id}/leave`, headers: { cookie: owner.cookie } })).statusCode).toBe(403);
  });

  it("owner_sets_whether_banterai_listens", async () => {
    const { app, owner } = await makeCircle();
    const quiet = (await app.inject({ method: "POST", url: "/api/circles", headers: { cookie: owner.cookie }, payload: { name: "Quiet Lads", agentListens: false } })).json();
    const list = async () => (await app.inject({ method: "GET", url: "/api/circles", headers: { cookie: owner.cookie } })).json().circles;
    expect((await list()).find((c: any) => c.id === quiet.id).agentListens).toBe(false);
    const ada = await register(app, "ada", addr());
    await app.inject({ method: "POST", url: "/api/circles/join", headers: { cookie: ada.cookie }, payload: { inviteCode: quiet.inviteCode } });
    const set = (cookie: string, v: boolean) => app.inject({ method: "PATCH", url: `/api/circles/${quiet.id}`, headers: { cookie }, payload: { agentListens: v } });
    expect((await set(ada.cookie, true)).statusCode).toBe(403); // members can't change it
    expect((await set(owner.cookie, true)).statusCode).toBe(200);
    expect((await list()).find((c: any) => c.id === quiet.id).agentListens).toBe(true);
  });

  it("posting_a_message_hands_it_to_banterai", async () => {
    const heard: unknown[] = [];
    t = await testApp({ agent: { onMessage: async (m) => void heard.push(m) } });
    const owner = await register(t.app, "tunde", addr());
    const circle = (await t.app.inject({ method: "POST", url: "/api/circles", headers: { cookie: owner.cookie }, payload: { name: "Yaba Ballers" } })).json();
    const res = await t.app.inject({ method: "POST", url: `/api/circles/${circle.id}/messages`, headers: { cookie: owner.cookie }, payload: { body: "@BanterAI Saka scores" } });
    await new Promise((r) => setTimeout(r, 10)); // BanterAI runs after the reply, never delaying it
    expect(heard).toEqual([{ id: res.json().id, circleId: circle.id, authorId: res.json().author.id, kind: "text", body: "@BanterAI Saka scores" }]);
  });

  it("messages_page_newest_first_with_before_cursor", async () => {
    const { app, owner, circle } = await makeCircle();
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      const r = await app.inject({ method: "POST", url: `/api/circles/${circle.id}/messages`, headers: { cookie: owner.cookie }, payload: { body: `m${i}` } });
      ids.push(r.json().id);
    }
    const page = await app.inject({ method: "GET", url: `/api/circles/${circle.id}/messages?limit=2`, headers: { cookie: owner.cookie } });
    expect(page.json().messages.map((m: any) => m.body)).toEqual(["m4", "m3"]);
    const older = await app.inject({ method: "GET", url: `/api/circles/${circle.id}/messages?limit=2&before=${ids[3]}`, headers: { cookie: owner.cookie } });
    expect(older.json().messages.map((m: any) => m.body)).toEqual(["m2", "m1"]);
  });

  it("message_body_is_validated", async () => {
    const { app, owner, circle } = await makeCircle();
    const post = (body: string) => app.inject({ method: "POST", url: `/api/circles/${circle.id}/messages`, headers: { cookie: owner.cookie }, payload: { body } });
    expect((await post("   ")).statusCode).toBe(400);
    expect((await post("x".repeat(1001))).statusCode).toBe(400);
  });

  it("my_circles_lists_membership_with_last_message", async () => {
    const { app, owner, circle } = await makeCircle();
    await app.inject({ method: "POST", url: `/api/circles/${circle.id}/messages`, headers: { cookie: owner.cookie }, payload: { body: "first" } });
    const list = await app.inject({ method: "GET", url: "/api/circles", headers: { cookie: owner.cookie } });
    expect(list.json().circles).toMatchObject([{ id: circle.id, name: "Yaba Ballers", members: 1, lastMessage: { body: "first" } }]);
  });
});
