import cookie from "@fastify/cookie";
import Fastify from "fastify";

import { accountRoutes } from "./accounts/routes.js";
import { HttpError, type Chain } from "./accounts/service.js";
import type { Config } from "./config.js";
import type { Db } from "./db/client.js";

export type AppDeps = { db: Db; config: Config; chain: Chain; now?: () => Date };

export function buildApp(deps: AppDeps) {
  const app = Fastify({ logger: deps.config.env === "development" });
  const now = deps.now ?? (() => new Date());
  app.register(cookie);

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof HttpError) return reply.code(err.status).send({ error: err.message, ...err.extra });
    app.log.error(err);
    return reply.code(500).send({ error: "Something went wrong on our side." });
  });

  app.get("/api/health", async () => ({ ok: true }));
  app.register(async (scope) => accountRoutes(scope, { db: deps.db, chain: deps.chain, now, secureCookies: deps.config.env === "production" }));
  return app;
}
