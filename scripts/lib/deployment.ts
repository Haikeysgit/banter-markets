// Deploy the app's test USD token and the markets contract to Stellar testnet, from the committed
// wasm through the JavaScript SDK (no Stellar CLI). Used by `pnpm contract:deploy` (the hosted
// deployment) and `pnpm demo` (a judge's own fresh one).
import { Address, Asset, Operation, hash, nativeToScVal, type Keypair } from "@stellar/stellar-sdk";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

import type { Role } from "../../server/src/chain/keys.js";
import { EXPLORER, PASSPHRASE, RPC_URL, friendbot, submitClassic, submitOp } from "../../server/src/chain/network.js";
import { invokeAs } from "../../server/src/chain/invoke.js";

export const MAX_BET = 5_000_000_000n; // $500 per bet, 7 decimals
export const HOUSE_FLOAT = 10_000_000n * 10_000_000n; // 10 million test USD for market liquidity
const WASM_PATHS = ["contracts/markets/markets.wasm", "target/wasm32v1-none/release/markets.wasm"];

export function loadWasm(root = "."): Buffer {
  const p = WASM_PATHS.map((w) => `${root}/${w}`).find(existsSync);
  if (!p) throw new Error("No markets.wasm found. Run `pnpm contract:build` first.");
  return readFileSync(p);
}

export async function deployAll(keys: Record<Role, Keypair>, wasm: Buffer, say: (line: string) => void = console.log) {
  const txs: Record<string, string> = {};
  const log = (what: string, h: string) => {
    txs[what] = h;
    say(`${what.padEnd(16)} ${EXPLORER}${h}`);
  };

  say("Funding operator accounts from friendbot...");
  for (const k of Object.values(keys)) await friendbot(k.publicKey());

  // The app's own test dollar: a classic asset wrapped as a Stellar Asset Contract (spec D17).
  const asset = new Asset("TUSD", keys.issuer.publicKey());
  const usdc = asset.contractId(PASSPHRASE);
  try {
    log("token contract", (await submitOp(keys.issuer, Operation.createStellarAssetContract({ asset }))).hash);
  } catch (e) {
    if (!/exist/i.test(String(e))) throw e;
    say("token contract   already deployed");
  }

  // The house is a classic account, so it needs a trustline before it can hold test USD.
  log("house trustline", (await submitClassic(keys.house, Operation.changeTrust({ asset }))).hash);
  log("house float", (await invokeAs(keys.issuer, usdc, "mint", [new Address(keys.house.publicKey()).toScVal(), nativeToScVal(HOUSE_FLOAT, { type: "i128" })])).hash);

  log("upload wasm", (await submitOp(keys.admin, Operation.uploadContractWasm({ wasm }))).hash);
  const deployed = await submitOp(
    keys.admin,
    Operation.createCustomContract({
      address: new Address(keys.admin.publicKey()),
      wasmHash: hash(wasm),
      salt: randomBytes(32),
      // Constructor: (admin, usdc, resolver, house, max_bet). Runs inside this transaction.
      constructorArgs: [
        new Address(keys.admin.publicKey()).toScVal(),
        new Address(usdc).toScVal(),
        new Address(keys.resolver.publicKey()).toScVal(),
        new Address(keys.house.publicKey()).toScVal(),
        nativeToScVal(MAX_BET, { type: "i128" }),
      ],
    }),
  );
  log("deploy markets", deployed.hash);
  const markets = Address.fromScVal(deployed.result.returnValue!).toString();

  return {
    network: "testnet",
    rpc: RPC_URL,
    markets,
    usdc,
    asset: `TUSD:${keys.issuer.publicKey()}`,
    wasmHash: Buffer.from(hash(wasm)).toString("hex"),
    maxBet: MAX_BET.toString(),
    admin: keys.admin.publicKey(),
    house: keys.house.publicKey(),
    resolver: keys.resolver.publicKey(),
    sponsor: keys.sponsor.publicKey(),
    deployedAt: new Date().toISOString(),
    txs,
  };
}
