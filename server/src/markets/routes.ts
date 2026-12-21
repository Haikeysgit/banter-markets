import type { FastifyInstance } from "fastify";

import { requireUser } from "../accounts/routes.js";
import type { Db } from "../db/client.js";
import type { Hub } from "../stream/hub.js";
import { dismissDraft, ledger, openMarket, prepareBet, quoteMarket, submitBet, type MarketsChain } from "./service.js";

export function marketRoutes(app: FastifyInstance, deps: { db: Db; chain: MarketsChain; hub: Hub; now: () => Date }) {
  const { db, chain, hub, now } = deps;
  const user = (req: Parameters<typeof requireUser>[1]) => requireUser(db, req, now());

  app.post<{ Params: { id: string } }>("/api/markets/:id/create", async (req) => openMarket(db, chain, hub, await user(req), req.params.id, now()));

  app.post<{ Params: { id: string } }>("/api/markets/:id/dismiss", async (req, reply) => {
    await dismissDraft(db, await user(req), req.params.id);
    return reply.code(204).send();
  });

  app.get<{ Params: { id: string }; Querystring: { side?: string; amount?: string } }>("/api/markets/:id/quote", async (req) =>
    quoteMarket(db, chain, await user(req), req.params.id, String(req.query.side), String(req.query.amount)),
  );

  app.post("/api/bets/prepare", async (req) => prepareBet(db, chain, await user(req), (req.body ?? {}) as any, now()));

  app.post("/api/bets/submit", async (req) => submitBet(db, chain, await user(req), (req.body ?? {}) as any, now(), req.ip));

  app.get<{ Querystring: { cursor?: string } }>("/api/ledger", async (req) => ledger(db, await user(req), req.query.cursor));
}
