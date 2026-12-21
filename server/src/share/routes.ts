import type { FastifyInstance } from "fastify";
import { existsSync, readFileSync } from "node:fs";

import { requireUser } from "../accounts/routes.js";
import { HttpError } from "../accounts/service.js";
import type { Db } from "../db/client.js";
import { cardPng } from "./image.js";
import { sharePage } from "./render.js";
import { shareMarket, sharedMarket, unshareMarket } from "./service.js";

/** Share links: creator-only switches, the public card JSON, the preview page and its image. */
export function shareRoutes(app: FastifyInstance, deps: { db: Db; now: () => Date; origin: string; webIndex?: string }) {
  const { db, now, origin } = deps;
  const user = (req: Parameters<typeof requireUser>[1]) => requireUser(db, req, now());
  const index = () => (deps.webIndex && existsSync(deps.webIndex) ? readFileSync(deps.webIndex, "utf8") : undefined);

  app.post<{ Params: { id: string } }>("/api/markets/:id/share", async (req) => shareMarket(db, await user(req), req.params.id, origin));

  app.delete<{ Params: { id: string } }>("/api/markets/:id/share", async (req, reply) => {
    await unshareMarket(db, await user(req), req.params.id);
    return reply.code(204).send();
  });

  app.get<{ Params: { shareId: string } }>("/api/shared/:shareId", async (req) => {
    const s = await sharedMarket(db, req.params.shareId);
    if (!s) throw new HttpError(404, "This link isn't shared any more.");
    return s;
  });

  app.get<{ Params: { shareId: string } }>("/m/:shareId", async (req, reply) => {
    const s = await sharedMarket(db, req.params.shareId);
    if (!s) throw new HttpError(404, "This link isn't shared any more.");
    reply.header("cache-control", "public, max-age=60");
    return reply.type("text/html; charset=utf-8").send(sharePage(s, { origin, path: `/m/${req.params.shareId}`, indexHtml: index() }));
  });

  app.get<{ Params: { shareId: string } }>("/m/:shareId/card.png", async (req, reply) => {
    const s = await sharedMarket(db, req.params.shareId);
    if (!s) throw new HttpError(404, "This link isn't shared any more.");
    reply.header("cache-control", "public, max-age=300");
    return reply.type("image/png").send(cardPng(s));
  });
}
