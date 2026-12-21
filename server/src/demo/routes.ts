import type { FastifyInstance } from "fastify";

import { requireUser } from "../accounts/routes.js";
import { startReplay } from "./replay.js";
import { joinDemo, type DemoDeps } from "./seed.js";

/** The judge demo: join the seeded demo circle, and start a historical replay there. */
export function demoRoutes(app: FastifyInstance, deps: DemoDeps) {
  const user = (req: Parameters<typeof requireUser>[1]) => requireUser(deps.db, req, deps.now());
  app.post("/api/demo/start", async (req) => joinDemo(deps, await user(req)));
  app.post("/api/demo/replay", async (req) => startReplay(deps, await user(req)));
}
