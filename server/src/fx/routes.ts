import type { FastifyInstance } from "fastify";

import type { Db } from "../db/client.js";
import { currentRate } from "./worker.js";

/** The naira estimate shown next to dollar amounts, or { hidden: true } when it isn't fresh. */
export function fxRoutes(app: FastifyInstance, deps: { db: Db; now: () => Date }) {
  app.get("/api/fx", async () => currentRate(deps.db, deps.now()));
}
