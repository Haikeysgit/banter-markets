import cookie from "@fastify/cookie";
import Fastify from "fastify";

import { accountRoutes } from "./accounts/routes.js";
import { HttpError, type Chain } from "./accounts/service.js";
import type { Config } from "./config.js";
import type { Db } from "./db/client.js";
import { circleRoutes } from "./circles/routes.js";
import { Limits } from "./limits.js";
import { Hub } from "./stream/hub.js";
import { streamRoutes } from "./stream/routes.js";
import fastifyStatic from "@fastify/static";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { Provisioner } from "./accounts/provision.js";
import { ChallengeStore } from "./accounts/signers.js";
import { EXPLORER } from "./chain/network.js";
import { demoRoutes } from "./demo/routes.js";
import type { DemoDeps } from "./demo/seed.js";
import { fxRoutes } from "./fx/routes.js";
import { shareRoutes } from "./share/routes.js";
import { marketRoutes } from "./markets/routes.js";
import type { MarketsChain } from "./markets/service.js";

/** BanterAI hears every member message after it is saved (agent/behaviors.ts). */
export type AgentHook = { onMessage(m: { id: string; circleId: string; authorId: string | null; kind: string; body: string }): Promise<void> };

export type AppDeps = {
  db: Db;
  config: Config;
  chain: Chain;
  markets?: MarketsChain;
  /** The judge demo kit (seeded circle, demo friends, historical replay); off when not set. */
  demo?: DemoDeps;
  /** Contract ids the browser checks every bet against before signing. */
  contracts?: { markets: string; token: string };
  now?: () => Date;
  hub?: Hub;
  agent?: AgentHook;
};

export function buildApp(deps: AppDeps) {
  // Production keeps the errors and leaves out who asked for what.
  const logger = { development: true, production: { level: "error" }, test: false }[deps.config.env];
  const app = Fastify({ logger, trustProxy: (_address, hop) => hop < deps.config.proxyHops });
  const now = deps.now ?? (() => new Date());
  app.register(cookie);

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof HttpError) return reply.code(err.status).send({ error: err.message, ...err.extra });
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status >= 400 && status < 500) return reply.code(status).send({ error: "That request couldn't be read." });
    app.log.error(err);
    return reply.code(500).send({ error: "Something went wrong on our side." });
  });

  // One address may be a whole house on one wifi, so these are only high enough to stop a flood.
  const limits = new Limits();
  app.addHook("onRequest", async (req) => {
    const path = req.url.split("?")[0];
    if (path.startsWith("/api/accounts/")) limits.use(`accounts:${req.ip}`, 120, 60_000, "sign-ins from your network");
    else if (path.endsWith("/card.png")) limits.use(`cards:${req.ip}`, 120, 60_000, "requests from your network");
    else if (path.startsWith("/api/") && path !== "/api/health") limits.use(`api:${req.ip}`, 3_000, 60_000, "requests from your network");
  });

  const hub = deps.hub ?? new Hub();
  const challenges = new ChallengeStore(now);
  const wallets = new Provisioner({ db: deps.db, chain: deps.chain, now });
  if (deps.chain.planWallet) app.addHook("onReady", async () => void wallets.resume().catch((e) => app.log.error(e)));
  app.decorate("hub", hub);

  /** `you` is the address we count this visitor by: the check that TRUST_PROXY_HOPS fits the host. */
  app.get("/api/health", async (req) => ({ ok: true, you: req.ip }));
  app.get("/api/config", async () => ({ ...deps.contracts, network: "testnet", explorer: EXPLORER }));
  app.register(async (scope) => {
    accountRoutes(scope, {
      db: deps.db,
      hub,
      chain: deps.chain,
      wallets,
      now,
      secureCookies: deps.config.env === "production",
      site: { origin: deps.config.webOrigin, rpId: deps.config.rpId },
      challenges,
    });
    circleRoutes(scope, { db: deps.db, hub, now, limits, agent: deps.agent });
    streamRoutes(scope, { db: deps.db, hub, now });
    fxRoutes(scope, { db: deps.db, now });
    if (deps.demo) demoRoutes(scope, deps.demo);
    shareRoutes(scope, { db: deps.db, now, origin: deps.config.webOrigin, webIndex: deps.config.webDist ? `${deps.config.webDist}/index.html` : undefined });
    if (deps.markets) marketRoutes(scope, { db: deps.db, chain: deps.markets, wallets, hub, now, limits });
  });
  // Production: the built web app from this same origin (cookies and passkeys need one site).
  // Files are served as they are; any other page route gets the app, which routes in the browser.
  const dist = deps.config.webDist;
  if (dist && existsSync(join(dist, "index.html"))) {
    app.register(fastifyStatic, { root: dist, prefix: "/", wildcard: false, index: ["index.html"] });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith("/api/") || req.method !== "GET") return reply.code(404).send({ error: "Not found." });
      return reply.type("text/html; charset=utf-8").send(readFileSync(join(dist, "index.html"), "utf8"));
    });
  }
  return app;
}
