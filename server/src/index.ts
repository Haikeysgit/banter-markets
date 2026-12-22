// Server entry: config, database (migrations on boot), chain wiring, HTTP.
import { Address, Keypair, nativeToScVal } from "@stellar/stellar-sdk";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { buildApp } from "./app.js";
import { Indexer } from "./chain/indexer.js";
import { server as rpc } from "./chain/network.js";
import { Hub } from "./stream/hub.js";
import { call } from "./chain/invoke.js";
import * as onchain from "./chain/markets.js";
import { LanePool } from "./chain/lanes.js";
import { friendbot, laneFor, simulateRead } from "./chain/network.js";
import type { MarketsChain } from "./markets/service.js";
import { betLedger, reconcile, withdrawalLedger } from "./markets/submissions.js";
import { ACCOUNT_WASM_HASH, deployWallet, walletAddress, walletSigner } from "./chain/smartAccount.js";
import { SponsorGuard } from "./chain/sponsor.js";
import { scValToNative } from "@stellar/stellar-sdk";
import { sendAs } from "./chain/invoke.js";
import { loadOrCreateKeys, type Role } from "./chain/keys.js";
import { HttpError } from "./accounts/service.js";
import { loadConfig } from "./config.js";
import { createDb } from "./db/client.js";
import { EspnProvider } from "./football/espn.js";
import { livePrice } from "./pricing/sources.js";
import { EspnSeason } from "./season/espnSeason.js";
import { rememberPhotos } from "./football/art.js";
import { FplProvider } from "./football/fpl.js";
import { RateLimiter, liveFetch } from "./football/http.js";
import { WATCH_EVERY_MS, watchFixtures } from "./resolver/fixtureWatch.js";
import { Resolver, type ResolverDeps } from "./resolver/worker.js";
import { BanterAI } from "./agent/behaviors.js";
import { FxWorker } from "./fx/worker.js";
import { runFeatured, runMatchday, type MatchdayDeps } from "./markets/matchday.js";
import { DemoBettors } from "./demo/bettors.js";
import { settleDueReplays } from "./demo/replay.js";
import { prepareDemo, type DemoDeps } from "./demo/seed.js";
import { llmFromEnv } from "./agent/llm.js";
import { buildPlayerDirectory, type PlayerCandidate } from "./football/entityIndex.js";

// Local runs read server/.env (LLM keys); hosts set real environment variables instead.
const ENV_FILE = fileURLToPath(new URL("../.env", import.meta.url));
if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
const config = loadConfig();
const { db, close: closeDb } = await createDb({ url: config.databaseUrl, dir: join(config.dataDir, "pglite") });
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
  pool: new LanePool([laneFor(keys.sponsor)]),
};
// Extra accounts to pay for bets, so several people can bet in the same few seconds. They are
// derived from the sponsor's key, hold only free test XLM, and join as friendbot funds them.
for (let i = 0; i < 8; i++) {
  const key = Keypair.fromRawEd25519Seed(createHash("sha256").update(`${keys.sponsor.secret()}:payer:${i}`).digest());
  void friendbot(key.publicKey())
    .then(() => ctx.pool!.add(laneFor(key)))
    .catch((e) => console.error(`bet payer ${i} isn't available; the others carry on`, e));
}
const mint = async (to: string, amount: bigint, urgent = false) =>
  (await sendAs(ctx.pool!, keys.issuer, call(deployment.usdc, "mint", [new Address(to).toScVal(), nativeToScVal(amount, { type: "i128" })]), { urgent })).hash;
const indexer = new Indexer({
  db,
  hub,
  rpc,
  contractId: deployment.markets,
  // First boot reads from a day back; afterwards the stored cursor takes over.
  startLedger: Number(process.env.INDEXER_START_LEDGER) || (async () => (await rpc.getLatestLedger()).sequence - 17_280),
  log: (m, e) => console.error(m, e),
});
/** Send a bet, and have its market card updated the moment it lands. */
const submitBuy: MarketsChain["submitBuy"] = async (auth, inv, caller, hooks) => {
  const res = await onchain.submitBuy(ctx, auth, inv, caller, hooks);
  indexer.kick();
  return res;
};
// Football data, shared by BanterAI and the resolver. These are free, unofficial APIs: one gentle
// rate limit per source for everything we ask it, with answers kept on disk across restarts.
const cacheDir = join(config.dataDir, "http-cache");
const espnFetch = liveFetch(new RateLimiter(2, 5), { cacheDir });
const espn = new EspnProvider(espnFetch);
const fpl = new FplProvider(liveFetch(new RateLimiter(1, 5), { cacheDir }));

// Every player the data knows, built in the background at start and every 6 hours, so BanterAI
// never makes a chat wait for it. Until the first build finishes, a draft waits for that one build.
const RETRY_MS = 15 * 60_000;
let directory: PlayerCandidate[] | undefined;
let building: Promise<PlayerCandidate[]> | undefined;
const rebuildDirectory = (): Promise<PlayerCandidate[]> =>
  (building = buildPlayerDirectory(fpl, espn, new Date())
    .then(async (d) => {
      rememberPhotos(await fpl.squads());
      return (directory = d);
    })
    .catch((e) => {
      console.error("player directory build failed; trying again in 15 minutes", e);
      setTimeout(() => void rebuildDirectory(), RETRY_MS);
      return directory ?? [];
    }));
void rebuildDirectory();
void fpl.squads().then(rememberPhotos).catch(() => {});
setInterval(() => void rebuildDirectory(), 6 * 3_600_000);
const players = async () => {
  const all = directory ?? (await building!);
  // "I don't know that player" would be untrue: we couldn't load any.
  if (!all.length) throw new Error("the player list hasn't loaded yet");
  return all;
};

// Keep the next week's fixtures warm so drafting a market doesn't wait on dozens of requests.
// Opening odds the way a bookmaker sets them: match lines, a goals model, player scoring rates,
// then recent form (pricing/opening.ts). Never a flat 50%.
const price = livePrice(espn, fpl);
// League tables and Champions League results, for season-long markets.
const season = new EspnSeason(espnFetch);
const warmFixtures = (): Promise<unknown> => espn.getFixtures(new Date(), new Date(Date.now() + 7 * 86_400_000)).catch((e) => {
  console.error("fixture warm-up failed; trying again in 15 minutes", e);
  setTimeout(() => void warmFixtures(), RETRY_MS);
});
void warmFixtures();
setInterval(() => void warmFixtures(), 3 * 3_600_000);

const odds = {
  quote: (id: Buffer, side: onchain.Side, amount: bigint) => onchain.quote(ctx, id, side, amount),
  priceBps: (id: Buffer) => onchain.priceBps(ctx, id),
};
// BanterAI reads odds and posts messages. It gets no keys and no way to send a transaction.
const banterAI = new BanterAI({
  db,
  hub,
  draft: { espn, fpl, players, price, season },
  llm: llmFromEnv(process.env),
  chain: odds,
  now: () => new Date(),
});

// The judge demo kit: seeded circle, demo friends who bet while someone watches, historical replay.
const demo: DemoDeps = {
  db,
  hub,
  chain: {
    createMarket: (m) => onchain.createMarketOnChain(ctx, m),
    quote: odds.quote,
    priceBps: odds.priceBps,
    prepareBuy: (p) => onchain.prepareBuy(ctx, p),
    submitBuy,
    balanceOf: async () => 0n,
  },
  accounts: {
    createWallet: async (signer) => (await deployWallet(keys.sponsor, walletSigner(signer), (op) => sendAs(ctx.pool!, keys.sponsor, op))).address,
    mintTestUsd: (to, amount) => mint(to, amount),
  },
  resolver: {
    resolve: (id, outcome, hash) => onchain.resolveOnChain(ctx, id, outcome, hash),
    payout: (id, list) => onchain.payoutOnChain(ctx, id, list),
    setClose: (id, ts) => onchain.setCloseOnChain(ctx, id, ts),
  },
  houseAddress: deployment.house,
  draft: { espn, fpl, players, price, season },
  replayDir: fileURLToPath(new URL("../../fixtures/replay", import.meta.url)),
  seed: keys.sponsor.secret(),
  now: () => new Date(),
};
new DemoBettors(demo).start();
// Ready before anyone taps "Try the demo": friends' wallets and live markets, kept topped up. It
// waits a little so the football data warms up first and the opening prices aren't starved.
const warmDemo = () => void prepareDemo(demo).catch((e) => console.error("demo prep failed", e));
setTimeout(warmDemo, 20_000);
setInterval(warmDemo, 30 * 60_000);
setInterval(() => void settleDueReplays(demo).catch((e) => console.error("replay settle failed", e)), 5_000);

const app = buildApp({
  demo,
  db,
  config,
  hub,
  agent: banterAI,
  contracts: { markets: deployment.markets, token: deployment.usdc },
  markets: {
    createMarket: (m, urgent) => onchain.createMarketOnChain(ctx, m, urgent),
    quote: (id, side, amount) => onchain.quote(ctx, id, side, amount),
    priceBps: (id) => onchain.priceBps(ctx, id),
    prepareBuy: (p) => onchain.prepareBuy(ctx, p),
    submitBuy,
    prepareTransfer: (t) => onchain.prepareTransfer({ ...ctx, token: deployment.usdc }, t),
    submitTransfer: (auth, inv, caller, hooks) => onchain.submitTransfer(ctx, auth, inv, caller, hooks),
    txOutcome: (hash) => onchain.txOutcome(ctx, hash),
    balanceOf: async (address) => BigInt(scValToNative(await simulateRead(keys.sponsor.publicKey(), call(deployment.usdc, "balance", [new Address(address).toScVal()])))),
  },
  chain: {
    planWallet(signer, caller) {
      // Wallet creation is sponsored too, with a budget of its own.
      const who = { ip: caller?.ip, newWallet: true };
      if (!ctx.guard.take(who)) throw new HttpError(429, `Too many new accounts from your network. Try again in ${Math.ceil(ctx.guard.waitMs(who) / 60_000)} min.`);
      return walletAddress(keys.sponsor.publicKey(), walletSigner(signer));
    },
    createWallet: async (signer) => (await deployWallet(keys.sponsor, walletSigner(signer), (op) => sendAs(ctx.pool!, keys.sponsor, op, { urgent: true }))).address,
    async mintTestUsd(to, amount) {
      try {
        return await mint(to, amount, true);
      } catch (e) {
        // Users see a friendly message; operators need the real cause.
        console.error("faucet mint failed:", e);
        throw e;
      }
    },
  },
});
await app.listen({ port: config.port, host: "0.0.0.0" });

indexer.start();

// Bets and withdrawals cut off by a restart or a silent network: ask Stellar what became of them.
const settleLoose = () => void reconcile(db, { txOutcome: (hash) => onchain.txOutcome(ctx, hash) }, new Date()).catch((e) => console.error("settling loose transactions failed", e));
settleLoose();
setInterval(settleLoose, 15_000);

// Naira estimate from the street rate, every 30 minutes.
new FxWorker({ db, hub, now: () => new Date() }).start();

// Matchday: public markets for the next 36 hours of Premier League and Champions League. Runs at
// start and hourly; each run only opens what's missing.
const matchdayDeps: MatchdayDeps = {
    db,
    hub,
    chain: { createMarket: (m) => onchain.createMarketOnChain(ctx, m) },
    draft: { espn, fpl, players, price, season },
    topScorer: async (teamKey) => {
      const squad = (await fpl.squads()).filter((p) => p.teamKey === teamKey && p.seasonGoals > 0);
      return squad.sort((a, b) => b.seasonGoals - a.seasonGoals)[0]?.name;
    },
    now: () => new Date(),
};
const matchday = async () => {
  await runMatchday(matchdayDeps).catch((e) => console.error("matchday failed", e));
  // Then fill the gaps, so the board always has one market of each kind.
  await runFeatured(matchdayDeps).catch((e) => console.error("featured markets failed", e));
};
setTimeout(() => void matchday(), 30_000); // after the player list's first build
setInterval(() => void matchday(), 3_600_000);

// The house funds every market's pool: print it more test dollars before it runs out.
const HOUSE_LOW = 3_000_000n * 10_000_000n;
const topUpHouse = async () => {
  const held = BigInt(scValToNative(await simulateRead(keys.sponsor.publicKey(), call(deployment.usdc, "balance", [new Address(deployment.house).toScVal()]))));
  if (held < HOUSE_LOW) await mint(deployment.house, 10_000_000n * 10_000_000n);
};
const keepHouseFunded = () => void topUpHouse().catch((e) => console.error("house top-up failed", e));
keepHouseFunded();
setInterval(keepHouseFunded, 60_000);

// BanterAI's nudges and result announcements.
setInterval(() => void banterAI.tick().catch((e) => console.error("BanterAI pass failed", e)), 10_000);

// Settle closed markets and pay out (every minute), and watch open markets' kickoffs (every 10).
const resolverDeps: ResolverDeps = {
  db,
  chain: {
    resolve: (id, outcome, hash) => onchain.resolveOnChain(ctx, id, outcome, hash),
    payout: (id, list) => onchain.payoutOnChain(ctx, id, list),
    setClose: (id, ts) => onchain.setCloseOnChain(ctx, id, ts),
  },
  providers: { espn, fpl },
  season,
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

// One stray failure in the background shouldn't take everyone offline.
process.on("unhandledRejection", (e) => console.error("unhandled failure", e));

// Asked to stop (a new version going out): take no more requests, let bets on their way to Stellar
// finish, then go. Anything still open after that is settled from the chain at the next start.
let stopping = false;
const stop = async () => {
  if (stopping) return;
  stopping = true;
  setTimeout(() => process.exit(0), 25_000).unref();
  indexer.stop();
  resolver.stop();
  hub.disconnect();
  await Promise.allSettled([app.close(), betLedger.idle(), withdrawalLedger.idle()]);
  await closeDb().catch(() => {});
  process.exit(0);
};
process.on("SIGTERM", () => void stop());
process.on("SIGINT", () => void stop());
