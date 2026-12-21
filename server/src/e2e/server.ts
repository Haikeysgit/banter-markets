// The server for browser end-to-end tests: real app, in-memory database, fake chain and football
// data, BanterAI on its rule-based parser. Run: pnpm -F @banter/server e2e:server
import { BanterAI } from "../agent/behaviors.js";
import { buildApp } from "../app.js";
import { loadConfig } from "../config.js";
import { createDb } from "../db/client.js";
import { Hub } from "../stream/hub.js";
import { E2E_MARKETS, E2E_TOKEN, FakeChain } from "./fakeChain.js";
import { e2eFootball } from "./fixtures.js";

const port = Number(process.env.E2E_PORT ?? 8797);
const { db } = await createDb({ memory: true });
const hub = new Hub();
const chain = new FakeChain(db, hub);
const banterAI = new BanterAI({ db, hub, draft: e2eFootball(), chain, now: () => new Date() });
const app = buildApp({
  db,
  config: loadConfig({ NODE_ENV: "test", WEB_ORIGIN: process.env.WEB_ORIGIN ?? "http://localhost:5174" }),
  hub,
  chain: chain.accounts(),
  markets: chain,
  contracts: { markets: E2E_MARKETS, token: E2E_TOKEN },
  agent: banterAI,
});
await app.listen({ port, host: "127.0.0.1" });
console.log(`e2e server on ${port}`);
