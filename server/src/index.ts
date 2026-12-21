// Server entry: config, database (migrations on boot), chain wiring, HTTP.
import { Address, Keypair, nativeToScVal } from "@stellar/stellar-sdk";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { buildApp } from "./app.js";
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

const app = buildApp({
  db,
  config,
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
