// Server entry: config, database (migrations on boot), chain wiring, HTTP.
import { Address, Keypair, nativeToScVal } from "@stellar/stellar-sdk";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { buildApp } from "./app.js";
import { Indexer } from "./chain/indexer.js";
import { server as rpc } from "./chain/network.js";
import { Hub } from "./stream/hub.js";
import { call } from "./chain/invoke.js";
import * as onchain from "./chain/markets.js";
import { simulateRead } from "./chain/network.js";
import { ACCOUNT_WASM_HASH, deployWallet, walletSigner } from "./chain/smartAccount.js";
import { SponsorGuard } from "./chain/sponsor.js";
import { scValToNative } from "@stellar/stellar-sdk";
import { invokeAs } from "./chain/invoke.js";
import { loadOrCreateKeys, type Role } from "./chain/keys.js";
import { HttpError } from "./accounts/service.js";
import { loadConfig } from "./config.js";
import { createDb } from "./db/client.js";
import { EspnProvider } from "./football/espn.js";
import { FplProvider } from "./football/fpl.js";
import { RateLimiter, liveFetch } from "./football/http.js";
import { WATCH_EVERY_MS, watchFixtures } from "./resolver/fixtureWatch.js";
import { Resolver, type ResolverDeps } from "./resolver/worker.js";
import { BanterAI } from "./agent/behaviors.js";
import { FxWorker } from "./fx/worker.js";
import { runMatchday } from "./markets/matchday.js";
import { llmFromEnv } from "./agent/llm.js";
import { buildPlayerDirectory, type PlayerCandidate } from "./football/entityIndex.js";

// Local runs read server/.env (LLM keys); hosts set real environment variables instead.
const ENV_FILE = fileURLToPath(new URL("../.env", import.meta.url));
if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
const config = loadConfig();
const { db } = await createDb({ url: config.databaseUrl, dir: join(config.dataDir, "pglite") });
const keys = config.keysJson
  ? (Object.fromEntries(Object.entries(JSON.parse(config.keysJson) as Record<Role, string>).map(([r, s]) => [r, Keypair.fromSecret(s)])) as Record<Role, Keypair>)
  : loadOrCreateKeys(join(config.dataDir, "keys.json"));
const deployment = JSON.parse(readFileSync(config.deploymentsFile, "utf8"));

const hub = new Hub();
const ctx: onchain.ChainCtx = {
  markets: deployment.markets,
  house: keys.house,
  resolver: keys.resolver,
  sponsor: keys.sponsor,
  allow: { markets: deployment.markets, accountWasmHash: ACCOUNT_WASM_HASH, token: deployment.usdc },
  guard: new SponsorGuard(),
};
// Football data, shared by BanterAI and the resolver. At most one request a second per source:
// these are free, unofficial APIs.
const espn = new EspnProvider(liveFetch(new RateLimiter(4, 8)));
const fpl = new FplProvider(liveFetch(new RateLimiter(1, 5)));

// Every player the data knows, built in the background at start and every 6 hours, so BanterAI
// never makes a chat wait for it. Until the first build finishes, a draft waits for that one build.
let directory: PlayerCandidate[] | undefined;
let building: Promise<PlayerCandidate[]> | undefined;
const rebuildDirectory = () =>
  (building = buildPlayerDirectory(fpl, espn, new Date())
    .then((d) => (directory = d))
    .catch((e) => {
      console.error("player directory build failed", e);
      return directory ?? [];
    }));
void rebuildDirectory();
setInterval(() => void rebuildDirectory(), 6 * 3_600_000);
const players = async () => directory ?? (await building!);

// Keep the next week's fixtures warm so drafting a market doesn't wait on dozens of requests.
const warmFixtures = () => espn.getFixtures(new Date(), new Date(Date.now() + 7 * 86_400_000)).catch((e) => console.error("fixture warm-up failed", e));
void warmFixtures();
setInterval(() => void warmFixtures(), 10 * 60_000);

const odds = {
  quote: (id: Buffer, side: onchain.Side, amount: bigint) => onchain.quote(ctx, id, side, amount),
  priceBps: (id: Buffer) => onchain.priceBps(ctx, id),
};
// BanterAI reads odds and posts messages. It gets no keys and no way to send a transaction.
const banterAI = new BanterAI({
  db,
  hub,
  draft: { espn, fpl, players },
  llm: llmFromEnv(process.env),
  chain: odds,
  now: () => new Date(),
});

const app = buildApp({
  db,
  config,
  hub,
  agent: banterAI,
  contracts: { markets: deployment.markets, token: deployment.usdc },
  markets: {
    createMarket: (m) => onchain.createMarketOnChain(ctx, m),
    quote: (id, side, amount) => onchain.quote(ctx, id, side, amount),
    priceBps: (id) => onchain.priceBps(ctx, id),
    prepareBuy: (p) => onchain.prepareBuy(ctx, p),
    submitBuy: (auth, inv, caller) => onchain.submitBuy(ctx, auth, inv, caller),
    prepareTransfer: (t) => onchain.prepareTransfer({ ...ctx, token: deployment.usdc }, t),
    submitTransfer: (auth, inv, caller) => onchain.submitTransfer(ctx, auth, inv, caller),
    balanceOf: async (address) => BigInt(scValToNative(await simulateRead(keys.sponsor.publicKey(), call(deployment.usdc, "balance", [new Address(address).toScVal()])))),
  },
  chain: {
    async createWallet(signer, caller) {
      // Wallet creation is sponsored, so it shares the sponsor's per-IP budget.
      if (!ctx.guard.take({ ip: caller?.ip ?? "unknown" })) throw new HttpError(429, "Too many new wallets from here. Try again in an hour.");
      return (await deployWallet(keys.sponsor, walletSigner(signer))).address;
    },
    async mintTestUsd(to, amount) {
      try {
        const sent = await invokeAs(keys.issuer, deployment.usdc, "mint", [new Address(to).toScVal(), nativeToScVal(amount, { type: "i128" })]);
        return sent.hash;
      } catch (e) {
        // Users see a friendly message; operators need the real cause.
        console.error("faucet mint failed:", e);
        throw e;
      }
    },
  },
});
await app.listen({ port: config.port, host: "0.0.0.0" });

// First boot reads from a day back; afterwards the stored cursor takes over.
const startLedger = Number(process.env.INDEXER_START_LEDGER) || (await rpc.getLatestLedger()).sequence - 17_280;
new Indexer({ db, hub, rpc, contractId: deployment.markets, startLedger, log: (m, e) => console.error(m, e) }).start();

// Naira estimate from the street rate, every 30 minutes.
new FxWorker({ db, hub, now: () => new Date() }).start();

// Matchday: public markets for the next 36 hours of Premier League and Champions League. Runs at
// start and hourly; each run only opens what's missing.
const matchday = () =>
  runMatchday({
    db,
    hub,
    chain: { createMarket: (m) => onchain.createMarketOnChain(ctx, m) },
    draft: { espn, fpl, players },
    topScorer: async (teamKey) => {
      const squad = (await fpl.squads()).filter((p) => p.teamKey === teamKey && p.seasonGoals > 0);
      return squad.sort((a, b) => b.seasonGoals - a.seasonGoals)[0]?.name;
    },
    now: () => new Date(),
  }).catch((e) => console.error("matchday failed", e));
setTimeout(() => void matchday(), 60_000); // after the player list's first build
setInterval(() => void matchday(), 3_600_000);

// BanterAI's nudges and result announcements.
setInterval(() => void banterAI.tick().catch((e) => console.error("BanterAI pass failed", e)), 60_000);

// Settle closed markets and pay out (every minute), and watch open markets' kickoffs (every 10).
const resolverDeps: ResolverDeps = {
  db,
  chain: {
    resolve: (id, outcome, hash) => onchain.resolveOnChain(ctx, id, outcome, hash),
    payout: (id, list) => onchain.payoutOnChain(ctx, id, list),
    setClose: (id, ts) => onchain.setCloseOnChain(ctx, id, ts),
  },
  providers: { espn, fpl },
  houseAddress: deployment.house, // the address the contract pays the house at
  now: () => new Date(),
};
const resolver = new Resolver(resolverDeps);
resolver.start();
let watching = false;
setInterval(async () => {
  if (watching) return;
  watching = true;
  try {
    await watchFixtures(resolverDeps);
  } catch (e) {
    console.error("fixture watch failed", e);
  } finally {
    watching = false;
  }
}, WATCH_EVERY_MS);
