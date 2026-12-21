import cookie from "@fastify/cookie";
import Fastify from "fastify";

import { accountRoutes } from "./accounts/routes.js";
import { HttpError, type Chain } from "./accounts/service.js";
import type { Config } from "./config.js";
import type { Db } from "./db/client.js";
import { circleRoutes } from "./circles/routes.js";
import { Hub } from "./stream/hub.js";
import { streamRoutes } from "./stream/routes.js";
import { ChallengeStore } from "./accounts/signers.js";
import { EXPLORER } from "./chain/network.js";
import { fxRoutes } from "./fx/routes.js";
import { marketRoutes } from "./markets/routes.js";
import type { MarketsChain } from "./markets/service.js";

/** BanterAI hears every member message after it is saved (agent/behaviors.ts). */
export type AgentHook = { onMessage(m: { id: string; circleId: string; authorId: string | null; kind: string; body: string }): Promise<void> };

export type AppDeps = {
  db: Db;
  config: Config;
  chain: Chain;
  markets?: MarketsChain;
  /** Contract ids the browser checks every bet against before signing. */
  contracts?: { markets: string; token: string };
  now?: () => Date;
  hub?: Hub;
  agent?: AgentHook;
};

export function buildApp(deps: AppDeps) {
  const app = Fastify({ logger: deps.config.env === "development" });
  const now = deps.now ?? (() => new Date());
  app.register(cookie);

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof HttpError) return reply.code(err.status).send({ error: err.message, ...err.extra });
    app.log.error(err);
    return reply.code(500).send({ error: "Something went wrong on our side." });
  });

  const hub = deps.hub ?? new Hub();
  const challenges = new ChallengeStore(now);
  app.decorate("hub", hub);

  app.get("/api/health", async () => ({ ok: true }));
  app.get("/api/config", async () => ({ ...deps.contracts, network: "testnet", explorer: EXPLORER }));
  app.register(async (scope) => {
    accountRoutes(scope, {
      db: deps.db,
      chain: deps.chain,
      now,
      secureCookies: deps.config.env === "production",
      site: { origin: deps.config.webOrigin, rpId: deps.config.rpId },
      challenges,
    });
    circleRoutes(scope, { db: deps.db, hub, now, agent: deps.agent });
    streamRoutes(scope, { db: deps.db, hub, now });
    fxRoutes(scope, { db: deps.db, now });
    if (deps.markets) marketRoutes(scope, { db: deps.db, chain: deps.markets, hub, now });
  });
  return app;
}
