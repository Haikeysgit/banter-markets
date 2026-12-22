// Circles: invite-only friend groups (max 50, D6) and their chat.
import { and, count, desc, eq, gt, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { randomInt } from "node:crypto";

import { HttpError } from "../accounts/service.js";
import type { Db } from "../db/client.js";
import { circleMembers, circles, markets, messages, users } from "../db/schema.js";
import type { Hub } from "../stream/hub.js";

export const MAX_MEMBERS = 50;
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
const inviteCode = () => Array.from({ length: 10 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");

export async function setAgentListens(db: Db, actorId: string, circleId: string, on: boolean) {
  const [circle] = await db.select().from(circles).where(eq(circles.id, circleId));
  if (!circle) throw new HttpError(404, "No such circle.");
  if (circle.ownerId !== actorId) throw new HttpError(403, "Only the circle's owner can change this.");
  await db.update(circles).set({ agentListens: on }).where(eq(circles.id, circleId));
}

export async function createCircle(db: Db, ownerId: string, rawName: string, agentListens = true) {
  const name = rawName.trim().replace(/\s+/g, " ");
  if (name.length < 3 || name.length > 40) throw new HttpError(400, "Circle names are 3 to 40 characters.");
  const mine = await db
    .select({ name: circles.name })
    .from(circles)
    .where(and(eq(circles.ownerId, ownerId), sql`lower(${circles.name}) = ${name.toLowerCase()}`));
  if (mine.length) throw new HttpError(409, "You already have a circle with that name.");
  return db.transaction(async (tx) => {
    const [circle] = await tx.insert(circles).values({ name, inviteCode: inviteCode(), ownerId, agentListens }).returning();
    await tx.insert(circleMembers).values({ circleId: circle.id, userId: ownerId, role: "owner" });
    return circle;
  });
}

/** Join by invite code. Joining twice is harmless. The circle row is locked so two joins can't pass 50. */
export async function joinCircle(db: Db, userId: string, code: string) {
  return db.transaction(async (tx) => {
    const [circle] = await tx.select().from(circles).where(eq(circles.inviteCode, code.trim())).for("update");
    if (!circle) throw new HttpError(404, "That invite link is not valid.");
    const [already] = await tx
      .select()
      .from(circleMembers)
      .where(and(eq(circleMembers.circleId, circle.id), eq(circleMembers.userId, userId)));
    if (already) return circle;
    const [{ n }] = await tx.select({ n: count() }).from(circleMembers).where(eq(circleMembers.circleId, circle.id));
    if (n >= MAX_MEMBERS) throw new HttpError(409, `This circle is full (${MAX_MEMBERS} members).`);
    await tx.insert(circleMembers).values({ circleId: circle.id, userId, role: "member" });
    return circle;
  });
}

/** Remove someone for good: they stop hearing the chat, and the link they know stops working. */
export async function removeMember(db: Db, hub: Hub, actorId: string, circleId: string, userId: string) {
  const [circle] = await db.select().from(circles).where(eq(circles.id, circleId));
  if (!circle) throw new HttpError(404, "No such circle.");
  if (circle.ownerId !== actorId) throw new HttpError(403, "Only the circle's creator can remove members.");
  if (userId === circle.ownerId) throw new HttpError(400, "The creator can't be removed.");
  await db.transaction(async (tx) => {
    await tx.update(circles).set({ inviteCode: inviteCode() }).where(eq(circles.id, circleId));
    await tx.delete(circleMembers).where(and(eq(circleMembers.circleId, circleId), eq(circleMembers.userId, userId)));
  });
  hub.drop(userId, `circle:${circleId}`);
}

const isDemoCircle = async (db: Db, circleId: string) => (await db.select({ demo: circles.isDemo }).from(circles).where(eq(circles.id, circleId)))[0]?.demo ?? false;
/** In the demo circle visitors are strangers: each meets only the demo friends. */
const friendsAnd = (userId: string) => or(eq(users.isDemo, true), eq(users.id, userId));
const visibleTo = (userId: string) => or(isNull(messages.audienceId), eq(messages.audienceId, userId));

/** Everyone in the circle, oldest member first (the group info screen). Members only. */
export async function listMembers(db: Db, userId: string, circleId: string) {
  await requireMember(db, userId, circleId);
  const rows = await db
    .select({ id: users.id, handle: users.handle, displayName: users.displayName, role: circleMembers.role, joinedAt: circleMembers.joinedAt })
    .from(circleMembers)
    .innerJoin(users, eq(users.id, circleMembers.userId))
    .where(and(eq(circleMembers.circleId, circleId), (await isDemoCircle(db, circleId)) ? friendsAnd(userId) : undefined))
    .orderBy(circleMembers.joinedAt, users.handle);
  return rows.map((r) => ({ ...r, joinedAt: r.joinedAt.toISOString() }));
}

/** Leave a circle. An owner who leaves hands the circle to the longest-standing member. */
export async function leaveCircle(db: Db, hub: Hub, userId: string, circleId: string) {
  await requireMember(db, userId, circleId);
  await db.transaction(async (tx) => {
    const [circle] = await tx.select().from(circles).where(eq(circles.id, circleId)).for("update");
    await tx.delete(circleMembers).where(and(eq(circleMembers.circleId, circleId), eq(circleMembers.userId, userId)));
    if (circle.ownerId !== userId) return;
    const [next] = await tx.select().from(circleMembers).where(eq(circleMembers.circleId, circleId)).orderBy(circleMembers.joinedAt).limit(1);
    if (!next) return; // last one out: the circle stays, empty
    await tx.update(circleMembers).set({ role: "owner" }).where(and(eq(circleMembers.circleId, circleId), eq(circleMembers.userId, next.userId)));
    await tx.update(circles).set({ ownerId: next.userId }).where(eq(circles.id, circleId));
  });
  hub.drop(userId, `circle:${circleId}`);
}

export async function isMember(db: Db, userId: string, circleId: string): Promise<boolean> {
  if (!/^[0-9a-f-]{36}$/i.test(circleId)) return false;
  const [row] = await db
    .select({ u: circleMembers.userId })
    .from(circleMembers)
    .where(and(eq(circleMembers.circleId, circleId), eq(circleMembers.userId, userId)));
  return !!row;
}

async function requireMember(db: Db, userId: string, circleId: string) {
  if (!(await isMember(db, userId, circleId))) throw new HttpError(403, "You're not in this circle.");
}

const messageView = {
  id: messages.id,
  circleId: messages.circleId,
  kind: messages.kind,
  body: messages.body,
  marketId: messages.marketId,
  createdAt: messages.createdAt,
  authorId: users.id,
  authorHandle: users.handle,
};

type Row = { id: string; circleId: string; kind: string; body: string; marketId: string | null; createdAt: Date; authorId: string | null; authorHandle: string | null };
const shape = (r: Row) => ({
  id: r.id,
  circleId: r.circleId,
  kind: r.kind,
  body: r.body,
  marketId: r.marketId,
  createdAt: r.createdAt.toISOString(),
  author: r.authorId ? { id: r.authorId, handle: r.authorHandle } : null,
});

/** Newest first; `before` is a message id to page older messages. */
export async function listMessages(db: Db, userId: string, circleId: string, before: string | undefined, limit: number) {
  await requireMember(db, userId, circleId);
  let cursor = sql`true`;
  if (before) {
    const [b] = await db.select({ seq: messages.seq }).from(messages).where(eq(messages.id, before));
    if (b) cursor = lt(messages.seq, b.seq);
  }
  const rows = await db
    .select(messageView)
    .from(messages)
    .leftJoin(users, eq(users.id, messages.authorId))
    .where(and(eq(messages.circleId, circleId), visibleTo(userId), cursor))
    .orderBy(desc(messages.seq))
    .limit(Math.min(Math.max(limit, 1), 50));
  return rows.map(shape);
}

export async function postMessage(db: Db, hub: Hub, userId: string, circleId: string, rawBody: string, now: Date) {
  await requireMember(db, userId, circleId);
  const body = rawBody.trim();
  if (!body || body.length > 1000) throw new HttpError(400, "Messages are 1 to 1,000 characters.");
  const audienceId = (await isDemoCircle(db, circleId)) ? userId : null;
  const [m] = await db.insert(messages).values({ circleId, authorId: userId, kind: "text", body, audienceId, createdAt: now }).returning();
  const [author] = await db.select({ handle: users.handle }).from(users).where(eq(users.id, userId));
  const view = shape({ ...m, authorId: userId, authorHandle: author.handle });
  hub.publish(`circle:${circleId}`, { type: "message", data: view, to: audienceId ?? undefined });
  return view;
}

/**
 * BanterAI speaking in a circle: plain text, or a market card pointing at a market. `answering` is
 * whoever it's talking to: in the demo circle only they see it, everywhere else everyone does.
 */
export async function postAgentMessage(db: Db, hub: Hub, circleId: string, body: string, now: Date, marketId: string | null = null, answering: string | null = null) {
  const audienceId = answering && (await isDemoCircle(db, circleId)) ? answering : null;
  const [m] = await db.insert(messages).values({ circleId, authorId: null, kind: marketId ? "market_card" : "agent", body, marketId, audienceId, createdAt: now }).returning();
  const view = shape({ ...m, authorId: null, authorHandle: null });
  hub.publish(`circle:${circleId}`, { type: "message", data: view, to: audienceId ?? undefined });
  return view;
}

/** The circles a user belongs to, with member count and last message, most recent first. */
export async function myCircles(db: Db, userId: string, now: Date) {
  const mine = await db
    .select({ id: circles.id, name: circles.name, inviteCode: circles.inviteCode, ownerId: circles.ownerId, isDemo: circles.isDemo, agentListens: circles.agentListens })
    .from(circleMembers)
    .innerJoin(circles, eq(circles.id, circleMembers.circleId))
    .where(eq(circleMembers.userId, userId));
  if (!mine.length) return [];
  const ids = mine.map((c) => c.id);
  const counts = await db
    .select({ circleId: circleMembers.circleId, n: count() })
    .from(circleMembers)
    .innerJoin(circles, eq(circles.id, circleMembers.circleId))
    .innerJoin(users, eq(users.id, circleMembers.userId))
    .where(and(inArray(circleMembers.circleId, ids), or(eq(circles.isDemo, false), friendsAnd(userId))))
    .groupBy(circleMembers.circleId);
  // "N live" counts only markets still taking bets.
  const live = await db
    .select({ circleId: markets.circleId, n: count() })
    .from(markets)
    .where(and(inArray(markets.circleId, ids), eq(markets.status, "open"), gt(markets.closeAt, now)))
    .groupBy(markets.circleId);
  const out = [];
  for (const c of mine) {
    const [last] = await db
      .select(messageView)
      .from(messages)
      .leftJoin(users, eq(users.id, messages.authorId))
      .where(and(eq(messages.circleId, c.id), visibleTo(userId)))
      .orderBy(desc(messages.seq))
      .limit(1);
    out.push({
      ...c,
      members: counts.find((x) => x.circleId === c.id)?.n ?? 0,
      liveMarkets: live.find((x) => x.circleId === c.id)?.n ?? 0,
      lastMessage: last ? shape(last) : null,
    });
  }
  return out.sort((a, b) => (b.lastMessage?.createdAt ?? "").localeCompare(a.lastMessage?.createdAt ?? ""));
}
