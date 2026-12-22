// The server for browser end-to-end tests: real app, in-memory database, fake chain and football
// data, BanterAI on its rule-based parser. Run: pnpm -F @banter/server e2e:server
import { fileURLToPath } from "node:url";

import { BanterAI } from "../agent/behaviors.js";
import { DemoBettors } from "../demo/bettors.js";
import { settleDueReplays } from "../demo/replay.js";
import type { DemoDeps } from "../demo/seed.js";
import { buildApp } from "../app.js";
import { loadConfig } from "../config.js";
import { createDb } from "../db/client.js";
import { Hub } from "../stream/hub.js";
import { E2E_MARKETS, E2E_TOKEN, FakeChain } from "./fakeChain.js";
import { runFeatured } from "../markets/matchday.js";
import { e2eFootball } from "./fixtures.js";

const port = Number(process.env.E2E_PORT ?? 8797);
const { db } = await createDb({ memory: true });
const hub = new Hub();
const chain = new FakeChain(db, hub);
const football = e2eFootball();
const banterAI = new BanterAI({ db, hub, draft: football, chain, now: () => new Date() });
const demo: DemoDeps = {
  db,
  hub,
  chain,
  accounts: chain.accounts(),
  resolver: chain.resolverChain(),
  houseAddress: "GBE3MF3N3HYENPEAEBRYK3DXUQUAV6WIMSW6EQZNQWVZ64W6GV6U435D",
  draft: football,
  replayDir: fileURLToPath(new URL("../../../fixtures/replay", import.meta.url)),
  seed: "e2e",
  now: () => new Date(),
};
new DemoBettors(demo).start(3_000);
setInterval(() => void settleDueReplays(demo).catch((e) => console.error("replay settle failed", e)), 2_000);
const app = buildApp({
  db,
  config: loadConfig({ NODE_ENV: "test", WEB_ORIGIN: process.env.WEB_ORIGIN ?? "http://localhost:5174" }),
  hub,
  chain: chain.accounts(),
  markets: chain,
  contracts: { markets: E2E_MARKETS, token: E2E_TOKEN },
  agent: banterAI,
  demo,
});
await runFeatured({ db, hub, chain, draft: e2eFootball(), topScorer: async (k) => (k === "arsenal" ? "Bukayo Saka" : k === "manchester-city" ? "Erling Haaland" : undefined), now: () => new Date() });
await app.listen({ port, host: "127.0.0.1" });
console.log(`e2e server on ${port}`);
