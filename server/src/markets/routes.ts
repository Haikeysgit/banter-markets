import type { FastifyInstance } from "fastify";

import { requireUser } from "../accounts/routes.js";
import type { Db } from "../db/client.js";
import type { Limits } from "../limits.js";
import type { Hub } from "../stream/hub.js";
import { prepareWithdraw, submitWithdraw, withdrawResult } from "../wallet/service.js";
import type { Provisioner } from "../accounts/provision.js";
import { HttpError } from "../accounts/service.js";
import { isMember } from "../circles/service.js";
import { leaderboard, myRecord } from "./leaderboard.js";
import { betResult, circleMarkets, dismissDraft, ledger, marketDetail, matchdayMarkets, myBets, openMarket, prepareBet, quoteMarket, submitBet, type MarketsChain } from "./service.js";

export function marketRoutes(app: FastifyInstance, deps: { db: Db; chain: MarketsChain; wallets: Provisioner; hub: Hub; now: () => Date; limits: Limits }) {
  const { db, chain, hub, now, limits } = deps;
  // Anything that touches the user's money waits until a brand-new wallet is ready.
  const holder = async (req: Parameters<typeof requireUser>[1]) => {
    const u = await user(req);
    await deps.wallets.ready(u);
    return u;
  };
  const user = (req: Parameters<typeof requireUser>[1]) => requireUser(db, req, now());

  app.post<{ Params: { id: string } }>("/api/markets/:id/create", async (req) => {
    const u = await user(req);
    limits.use(`markets:${u.id}`, 40, 3_600_000, "new markets"); // the house puts money in each one
    return openMarket(db, chain, hub, u, req.params.id, now());
  });

  app.get<{ Params: { id: string } }>("/api/circles/:id/markets", async (req) => ({ markets: await circleMarkets(db, await user(req), req.params.id) }));

  app.get<{ Params: { id: string } }>("/api/markets/:id", async (req) => ({ market: await marketDetail(db, await user(req), req.params.id) }));

  app.get("/api/matchday", async (req) => ({ markets: await matchdayMarkets(db, await user(req), now()) }));

  app.get("/api/me/bets", async (req) => ({ markets: await myBets(db, await user(req)) }));

  /** Best callers by profit, this week or all time: one circle's (members only), or public markets'. */
  app.get<{ Querystring: { circleId?: string; period?: string } }>("/api/leaderboard", async (req) => {
    const u = await user(req);
    const circleId = req.query.circleId;
    if (circleId && !(await isMember(db, u.id, circleId))) throw new HttpError(403, "You're not in this circle.");
    const since = req.query.period === "week" ? new Date(now().getTime() - 7 * 86_400_000) : undefined;
    return { rows: await leaderboard(db, { circleId: circleId || null, since }) };
  });

  app.get("/api/me/record", async (req) => myRecord(db, (await user(req)).id));

  app.get("/api/me/balance", async (req) => ({ balance: (await chain.balanceOf((await holder(req)).accountAddress)).toString() }));

  app.post<{ Params: { id: string } }>("/api/markets/:id/dismiss", async (req, reply) => {
    await dismissDraft(db, await user(req), req.params.id);
    return reply.code(204).send();
  });

  app.get<{ Params: { id: string }; Querystring: { side?: string; amount?: string } }>("/api/markets/:id/quote", async (req) =>
    quoteMarket(db, chain, await user(req), req.params.id, String(req.query.side), String(req.query.amount)),
  );

  app.post("/api/bets/prepare", async (req) => prepareBet(db, chain, await holder(req), (req.body ?? {}) as any, now()));

  app.post("/api/bets/submit", async (req) => submitBet(db, chain, await user(req), (req.body ?? {}) as any, now(), req.ip));

  /** The final word on a bet that hadn't confirmed yet: waits a while, or says it's still checking. */
  app.get<{ Params: { id: string } }>("/api/bets/:id", async (req) => betResult(db, await user(req), req.params.id));

  app.post("/api/wallet/withdraw/prepare", async (req) => prepareWithdraw(db, chain, await holder(req), (req.body ?? {}) as any, now()));

  app.post("/api/wallet/withdraw/submit", async (req) => submitWithdraw(db, chain, await user(req), (req.body ?? {}) as any, now(), req.ip));

  app.get<{ Params: { id: string } }>("/api/wallet/withdraw/:id", async (req) => withdrawResult(db, await user(req), req.params.id));

  app.get<{ Querystring: { cursor?: string } }>("/api/ledger", async (req) => ledger(db, await user(req), req.query.cursor));
}
