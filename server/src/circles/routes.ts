import type { FastifyInstance } from "fastify";
import { z } from "zod";

import { requireUser } from "../accounts/routes.js";
import { HttpError } from "../accounts/service.js";
import type { Db } from "../db/client.js";
import type { AgentHook } from "../app.js";
import type { Limits } from "../limits.js";
import type { Hub } from "../stream/hub.js";
import { createCircle, joinCircle, setAgentListens, leaveCircle, listMembers, listMessages, myCircles, postMessage, removeMember } from "./service.js";

export function circleRoutes(app: FastifyInstance, deps: { db: Db; hub: Hub; now: () => Date; limits: Limits; agent?: AgentHook }) {
  const { db, hub, now, limits } = deps;
  const user = (req: Parameters<typeof requireUser>[1]) => requireUser(db, req, now());

  app.get("/api/circles", async (req) => ({ circles: await myCircles(db, (await user(req)).id, now()) }));

  app.post("/api/circles", async (req, reply) => {
    const body = z.object({ name: z.string(), agentListens: z.boolean().optional() }).safeParse(req.body);
    if (!body.success) throw new HttpError(400, "A circle needs a name.");
    const u = await user(req);
    limits.use(`circles:${u.id}`, 20, 3_600_000, "new circles");
    const c = await createCircle(db, u.id, body.data.name, body.data.agentListens ?? true);
    reply.code(201);
    return { id: c.id, name: c.name, inviteCode: c.inviteCode };
  });

  /** Owner-only circle settings: whether BanterAI listens to arguments here. */
  app.patch<{ Params: { id: string } }>("/api/circles/:id", async (req) => {
    const body = z.object({ agentListens: z.boolean() }).safeParse(req.body);
    if (!body.success) throw new HttpError(400, "Nothing to change.");
    await setAgentListens(db, (await user(req)).id, req.params.id, body.data.agentListens);
    return { agentListens: body.data.agentListens };
  });

  app.post("/api/circles/join", async (req) => {
    const body = z.object({ inviteCode: z.string().min(1).max(64) }).safeParse(req.body);
    if (!body.success) throw new HttpError(400, "An invite code is required.");
    const c = await joinCircle(db, (await user(req)).id, body.data.inviteCode);
    return { id: c.id, name: c.name };
  });

  app.delete<{ Params: { id: string; userId: string } }>("/api/circles/:id/members/:userId", async (req, reply) => {
    await removeMember(db, hub, (await user(req)).id, req.params.id, req.params.userId);
    reply.code(204);
  });

  app.get<{ Params: { id: string } }>("/api/circles/:id/members", async (req) => ({ members: await listMembers(db, (await user(req)).id, req.params.id) }));

  app.post<{ Params: { id: string } }>("/api/circles/:id/leave", async (req, reply) => {
    await leaveCircle(db, hub, (await user(req)).id, req.params.id);
    return reply.code(204).send();
  });

  app.get<{ Params: { id: string }; Querystring: { before?: string; limit?: string } }>("/api/circles/:id/messages", async (req) => {
    const limit = Number(req.query.limit ?? 50) || 50;
    return { messages: await listMessages(db, (await user(req)).id, req.params.id, req.query.before, limit) };
  });

  app.post<{ Params: { id: string } }>("/api/circles/:id/messages", async (req, reply) => {
    const body = z.object({ body: z.string() }).safeParse(req.body);
    if (!body.success) throw new HttpError(400, "Messages are 1 to 1,000 characters.");
    const u = await user(req);
    limits.use(`messages:${u.id}`, 30, 60_000, "messages");
    const m = await postMessage(db, hub, u.id, req.params.id, body.data.body, now());
    // BanterAI answers in its own time: the sender's message is never held up by it.
    if (deps.agent) setImmediate(() => void deps.agent!.onMessage({ id: m.id, circleId: m.circleId, authorId: m.author!.id, kind: m.kind, body: m.body }));
    reply.code(201);
    return m;
  });
}
