import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";

import { converse, endConversation, type AgentDeps } from "../src/agent/converse.js";
import { createDb } from "../src/db/client.js";
import { circles, markets, users } from "../src/db/schema.js";
import type { MarketSubject } from "../src/resolver/rules.js";
import { NOW, TZ, draftDeps } from "./agentFixtures.js";

const MIN = 60_000;

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

async function setup() {
  const made = await createDb({ memory: true });
  close = made.close;
  const db = made.db;
  const [ada] = await db.insert(users).values({ handle: "ada", accountAddress: "CADA", signerKind: "passkey" }).returning();
  const [tunde] = await db.insert(users).values({ handle: "tunde", accountAddress: "CTUNDE", signerKind: "passkey" }).returning();
  const [circle] = await db.insert(circles).values({ name: "Yaba Ballers", inviteCode: "YABA01", ownerId: ada.id }).returning();
  const clock = { now: NOW };
  const deps: AgentDeps = { db, draft: draftDeps(), now: () => clock.now };
  const say = (text: string, who = ada.id) => converse(deps, { circleId: circle.id, userId: who, userTz: TZ }, text);
  const market = async (id: string) => {
    const [m] = await db.select().from(markets).where(eq(markets.id, id));
    return { ...m, subject: m.subject as MarketSubject };
  };
  return { db, ada, tunde, circle, clock, deps, say, market };
}

describe("BanterAI memory", () => {
  it("followup_edits_open_draft", async () => {
    const t = await setup();
    const first = await t.say("Saka will score");
    if (first?.type !== "draft") throw new Error(JSON.stringify(first));
    expect((await t.market(first.marketId)).subject.spec).toMatchObject({ stat: "goals", op: "gte", n: 1 });

    // Another member tweaks it: the same draft card changes, no second draft.
    const edit = await t.say("make it 2+", t.tunde.id);
    if (edit?.type !== "draft") throw new Error(JSON.stringify(edit));
    expect(edit.marketId).toBe(first.marketId);
    const m = await t.market(first.marketId);
    expect(m.subject.spec).toMatchObject({ player: { name: "Bukayo Saka" }, stat: "goals", op: "gte", n: 2 });
    expect(m.question).toMatch(/2\+ goals/);
    expect(m.status).toBe("draft");
    expect(await t.db.select().from(markets)).toHaveLength(1);
  });

  it("followup_swaps_the_player", async () => {
    const t = await setup();
    const first = await t.say("Saka will score");
    const edit = await t.say("Palmer, not Saka");
    if (first?.type !== "draft" || edit?.type !== "draft") throw new Error(JSON.stringify([first, edit]));
    expect(edit.marketId).toBe(first.marketId);
    const m = await t.market(first.marketId);
    expect(m.subject.spec).toMatchObject({ player: { name: "Cole Palmer", teamKey: "chelsea" } });
    expect(m.subject.fixture.key).toBe("chelsea|aston-villa|2026-12-21"); // Palmer's match, not Saka's
    expect(m.closeAt.toISOString()).toBe("2026-12-21T20:00:00.000Z");
  });

  it("clarify_then_answer_completes_draft", async () => {
    const t = await setup();
    const q = await t.say("Gabriel will score");
    if (q?.type !== "clarify") throw new Error(JSON.stringify(q));
    expect(q.text).toMatch(/Gabriel Magalhães/);
    const a = await t.say("Martinelli");
    if (a?.type !== "draft") throw new Error(JSON.stringify(a));
    expect((await t.market(a.marketId)).subject.spec).toMatchObject({ player: { name: "Gabriel Martinelli", teamKey: "arsenal" }, stat: "goals" });
  });

  it("unclear_answer_is_not_guessed", async () => {
    const t = await setup();
    await t.say("Gabriel will score");
    // "Gabriel" fits both options: no market is made from it.
    expect(await t.say("Gabriel")).toBeNull();
    expect(await t.db.select().from(markets)).toHaveLength(0);
    const a = await t.say("Magalhães");
    expect(a).toMatchObject({ type: "draft" });
  });

  it("clarify_accepts_the_option_number", async () => {
    const t = await setup();
    await t.say("Gabriel will score");
    const a = await t.say("the first one");
    if (a?.type !== "draft") throw new Error(JSON.stringify(a));
    expect((await t.market(a.marketId)).subject.spec).toMatchObject({ player: { name: "Gabriel Magalhães" } });
  });

  it("a_new_claim_replaces_the_conversation", async () => {
    const t = await setup();
    const first = await t.say("Saka will score");
    const second = await t.say("Haaland scores 2+");
    if (first?.type !== "draft" || second?.type !== "draft") throw new Error(JSON.stringify([first, second]));
    expect(second.marketId).not.toBe(first.marketId);
  });

  it("state_expires_after_create_or_30_min", async () => {
    const t = await setup();
    // 30 minutes idle: a follow-up no longer edits anything.
    const a = await t.say("Saka will score");
    if (a?.type !== "draft") throw new Error(JSON.stringify(a));
    t.clock.now = new Date(NOW.getTime() + 31 * MIN);
    expect(await t.say("make it 2+")).toBeNull();
    expect((await t.market(a.marketId)).subject.spec).toMatchObject({ n: 1 });

    // Created: the market is live, so it can't be edited.
    const b = await t.say("Saka will score");
    if (b?.type !== "draft") throw new Error(JSON.stringify(b));
    await t.db.update(markets).set({ status: "open" }).where(eq(markets.id, b.marketId));
    expect(await t.say("make it 2+")).toBeNull();
    expect((await t.market(b.marketId)).subject.spec).toMatchObject({ n: 1 });

    // "Not now": the conversation ends.
    const c = await t.say("Saka will score");
    if (c?.type !== "draft") throw new Error(JSON.stringify(c));
    await endConversation(t.db, t.circle.id);
    expect(await t.say("make it 2+")).toBeNull();
  });

  it("memory_is_per_circle", async () => {
    const t = await setup();
    const [other] = await t.db.insert(circles).values({ name: "Lekki FC", inviteCode: "LEKKI1", ownerId: t.ada.id }).returning();
    await t.say("Saka will score");
    expect(await converse(t.deps, { circleId: other.id, userId: t.ada.id, userTz: TZ }, "make it 2+")).toBeNull();
  });

  it("refusal_and_clarify_are_replies", async () => {
    const t = await setup();
    expect(await t.say("Saka is the best player")).toMatchObject({ type: "refuse" });
    expect(await t.say("Enyimba will beat Rangers")).toMatchObject({ type: "refuse" });
  });
});
