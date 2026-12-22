// Server-sent events: GET /api/stream?channels=global,circle:<id>. Resumes from Last-Event-ID;
// channels that cannot be replayed get one snapshot event first. Circle channels are members-only.
import type { FastifyInstance } from "fastify";

import { sessionUser } from "../accounts/routes.js";
import { HttpError } from "../accounts/service.js";
import { isMember, listMessages } from "../circles/service.js";
import type { Db } from "../db/client.js";
import type { Hub, StreamEvent } from "./hub.js";

const CIRCLE = /^circle:([0-9a-f-]{36})$/i;

export function streamRoutes(app: FastifyInstance, deps: { db: Db; hub: Hub; now: () => Date }) {
  const { db, hub, now } = deps;

  app.get<{ Querystring: { channels?: string; lastEventId?: string } }>("/api/stream", async (req, reply) => {
    const channels = [...new Set((req.query.channels ?? "global").split(",").map((c) => c.trim()).filter(Boolean))];
    if (!channels.length || channels.length > 20 || !channels.every((c) => c === "global" || CIRCLE.test(c))) {
      throw new HttpError(400, "Unknown stream channel.");
    }
    const circleIds = channels.flatMap((c) => CIRCLE.exec(c)?.[1] ?? []);
    const user = await sessionUser(db, req, now());
    if (circleIds.length && !user) throw new HttpError(401, "Sign in first.");
    for (const id of circleIds) {
      if (!(await isMember(db, user!.id, id))) throw new HttpError(403, "You're not in this circle.");
    }

    const lastEventId = (req.headers["last-event-id"] as string | undefined) ?? req.query.lastEventId;
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    const write = (e: StreamEvent) => res.write(`id: ${e.id}\nevent: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);

    // Subscribe first so nothing published while we build snapshots is lost.
    const queued: StreamEvent[] = [];
    let live = false;
    const sub = hub.subscribe(channels, lastEventId, (e) => (live ? write(e) : queued.push(e)), { userId: user?.id, end: () => res.end() });
    try {
      for (const ch of sub.needsSnapshot) {
        const m = CIRCLE.exec(ch);
        const data = m ? { channel: ch, messages: (await listMessages(db, user!.id, m[1], undefined, 50)).reverse() } : { channel: ch };
        write({ id: hub.latestId, channel: ch, type: "snapshot", data });
      }
    } catch {
      // Removed from the circle this very moment, or the database blinked: the app connects again.
      sub.unsubscribe();
      return void res.end();
    }
    sub.replay.forEach(write);
    queued.forEach(write);
    live = true;

    const keepAlive = setInterval(() => res.write(": keep-alive\n\n"), 25_000);
    req.raw.on("close", () => {
      clearInterval(keepAlive);
      sub.unsubscribe();
    });
  });
}
