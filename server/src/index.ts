// Server entry: config, database (migrations on boot), chain wiring, HTTP.
import { Address, Keypair, nativeToScVal } from "@stellar/stellar-sdk";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { buildApp } from "./app.js";
import { Indexer } from "./chain/indexer.js";
import { server as rpc } from "./chain/network.js";
import { Hub } from "./stream/hub.js";
import { call } from "./chain/invoke.js";
import * as onchain from "./chain/markets.js";
import { simulateRead } from "./chain/network.js";
import { ACCOUNT_WASM_HASH } from "./chain/smartAccount.js";
import { SponsorGuard } from "./chain/sponsor.js";
import { scValToNative } from "@stellar/stellar-sdk";
import { invokeAs } from "./chain/invoke.js";
import { loadOrCreateKeys, type Role } from "./chain/keys.js";
import { loadConfig } from "./config.js";
import { createDb } from "./db/client.js";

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
  allow: { markets: deployment.markets, accountWasmHash: ACCOUNT_WASM_HASH },
  guard: new SponsorGuard(),
};
const app = buildApp({
  db,
  config,
  hub,
  markets: {
    createMarket: (m) => onchain.createMarketOnChain(ctx, m),
    quote: (id, side, amount) => onchain.quote(ctx, id, side, amount),
    priceBps: (id) => onchain.priceBps(ctx, id),
    prepareBuy: (p) => onchain.prepareBuy(ctx, p),
    submitBuy: (auth, inv, caller) => onchain.submitBuy(ctx, auth, inv, caller),
    balanceOf: async (address) => BigInt(scValToNative(await simulateRead(keys.sponsor.publicKey(), call(deployment.usdc, "balance", [new Address(address).toScVal()])))),
  },
  chain: {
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
