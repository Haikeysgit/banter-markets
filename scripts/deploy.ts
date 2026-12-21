// Deploy the markets contract and the app's test USD token to Stellar testnet for the hosted app.
// Writes public ids to deployments/testnet.json. Keys stay in git-ignored .data/.
import { mkdirSync, writeFileSync } from "node:fs";

import { loadOrCreateKeys } from "../server/src/chain/keys.js";
import { deployAll, loadWasm } from "./lib/deployment.js";

const out = await deployAll(loadOrCreateKeys(), loadWasm());
mkdirSync("deployments", { recursive: true });
writeFileSync("deployments/testnet.json", JSON.stringify(out, null, 2) + "\n");
console.log(`\nmarkets contract  ${out.markets}\ntest USD token    ${out.usdc}\nwrote deployments/testnet.json`);
