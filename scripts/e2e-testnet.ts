// End-to-end proof on Stellar testnet (AC2): two smart accounts bet with sponsored fees, a market
// resolves and pays out, a second market voids and refunds, and an over-cap bet is refused.
// Writes every transaction hash to deployments/testnet-e2e.json.
import { Address, Keypair, hash, nativeToScVal, scValToNative, xdr } from "@stellar/stellar-sdk";
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

import { loadOrCreateKeys } from "../server/src/chain/keys.js";
import { EXPLORER, simulateRead } from "../server/src/chain/network.js";
import { call, invokeAs, invokeAsSmartAccount } from "../server/src/chain/invoke.js";
import { deploySmartAccount } from "../server/src/chain/smartAccount.js";

const dep = JSON.parse(readFileSync("deployments/testnet.json", "utf8"));
const keys = loadOrCreateKeys();
const USD = 10_000_000n;
const results: { step: string; hash?: string; note?: string }[] = [];
const ok = (step: string, h: string) => {
  results.push({ step, hash: h });
  console.log(`ok   ${step.padEnd(34)} ${EXPLORER}${h}`);
};
const i128 = (v: bigint) => nativeToScVal(v, { type: "i128" });
const addr = (a: string) => new Address(a).toScVal();
const bytes32 = (label: string) => xdr.ScVal.scvBytes(hash(Buffer.from(label)));
const side = (s: "Yes" | "No" | "Void") => xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(s)]);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function balance(who: string): Promise<bigint> {
  return BigInt(scValToNative(await simulateRead(keys.sponsor.publicKey(), call(dep.usdc, "balance", [addr(who)]))));
}
async function quote(id: xdr.ScVal, s: "Yes" | "No", amount: bigint): Promise<bigint> {
  return BigInt(scValToNative(await simulateRead(keys.sponsor.publicKey(), call(dep.markets, "quote", [id, side(s), i128(amount)]))));
}

// Two bettors: smart accounts with a fresh Ed25519 owner each. The sponsor pays every fee.
const owners = [Keypair.random(), Keypair.random()];
const accounts: string[] = [];
for (const [i, owner] of owners.entries()) {
  const sa = await deploySmartAccount(keys.sponsor, owner);
  accounts.push(sa.address);
  ok(`smart account ${i + 1} created`, sa.hash);
  ok(`smart account ${i + 1} funded 2,000`, (await invokeAs(keys.issuer, dep.usdc, "mint", [addr(sa.address), i128(2_000n * USD)])).hash);
}
const [ada, tunde] = accounts;

async function createMarket(label: string, closeInSecs: number): Promise<{ id: xdr.ScVal; closeTs: number }> {
  const closeTs = Math.floor(Date.now() / 1000) + closeInSecs;
  const id = xdr.ScVal.scvBytes(randomBytes(32));
  const sent = await invokeAs(keys.house, dep.markets, "create_market", [
    id,
    nativeToScVal(BigInt(closeTs), { type: "u64" }),
    i128(1_000n * USD),
    nativeToScVal(5000, { type: "u32" }),
    bytes32(label),
  ]);
  ok(`create market (${label})`, sent.hash);
  return { id, closeTs };
}

async function bet(who: number, id: xdr.ScVal, s: "Yes" | "No", amount: bigint): Promise<bigint> {
  const q = await quote(id, s, amount);
  const minShares = (q * 95n) / 100n; // spec D8: small moves pass, a bigger move fails
  const sent = await invokeAsSmartAccount(keys.sponsor, accounts[who], owners[who], dep.markets, "buy", [
    addr(accounts[who]),
    id,
    side(s),
    i128(amount),
    i128(minShares),
  ]);
  const shares = BigInt(scValToNative(sent.result.returnValue!));
  ok(`bet ${s} $${amount / USD} (pays $${Number(shares) / 1e7})`, sent.hash);
  return shares;
}

async function waitForClose(closeTs: number) {
  const ms = closeTs * 1000 - Date.now() + 12_000; // ledger time trails wall time by a few seconds
  if (ms > 0) {
    console.log(`     waiting ${Math.ceil(ms / 1000)} s for the market to close...`);
    await sleep(ms);
  }
}

// ---- Market A: resolves YES and pays out ----
const a = await createMarket("e2e market A", 60);
const adaShares = await bet(0, a.id, "Yes", 10n * USD);
await bet(1, a.id, "No", 20n * USD);

// Over the $500 cap: refused by the contract (OverMaxBet), nothing submitted or charged.
try {
  await invokeAsSmartAccount(keys.sponsor, ada, owners[0], dep.markets, "buy", [addr(ada), a.id, side("Yes"), i128(501n * USD), i128(0n)]);
  throw new Error("a $501 bet was accepted");
} catch (e) {
  const msg = String(e);
  if (!/Error\(Contract, #9\)/.test(msg)) throw e;
  results.push({ step: "bet $501 refused", note: "Error(Contract, #9) OverMaxBet at simulation; nothing submitted" });
  console.log("ok   bet $501 refused (OverMaxBet)");
}

await waitForClose(a.closeTs);
ok("resolve market A as YES", (await invokeAs(keys.resolver, dep.markets, "resolve", [a.id, side("Yes"), bytes32("e2e evidence A")])).hash);
const adaBefore = await balance(ada);
ok("payout market A", (await invokeAs(keys.sponsor, dep.markets, "payout", [a.id, xdr.ScVal.scvVec([addr(ada), addr(tunde), addr(dep.house)])])).hash);
const adaGot = (await balance(ada)) - adaBefore;
if (adaGot !== adaShares) throw new Error(`winner got ${adaGot}, expected ${adaShares}`);
console.log(`     winner received exactly her locked payout: $${Number(adaGot) / 1e7}`);

// ---- Market B: voids and refunds every cent ----
const b = await createMarket("e2e market B", 45);
const tundeBefore = await balance(tunde);
await bet(1, b.id, "Yes", 5n * USD);
await waitForClose(b.closeTs);
ok("resolve market B as Void", (await invokeAs(keys.resolver, dep.markets, "resolve", [b.id, side("Void"), bytes32("e2e evidence B")])).hash);
ok("refund market B", (await invokeAs(keys.sponsor, dep.markets, "payout", [b.id, xdr.ScVal.scvVec([addr(tunde), addr(dep.house)])])).hash);
if ((await balance(tunde)) !== tundeBefore) throw new Error("void did not refund the bet exactly");
console.log("     void refunded the bettor exactly");

writeFileSync(
  "deployments/testnet-e2e.json",
  JSON.stringify({ markets: dep.markets, ranAt: new Date().toISOString(), smartAccounts: accounts, results }, null, 2) + "\n",
);
console.log(`\n${results.filter((r) => r.hash).length} transactions; wrote deployments/testnet-e2e.json`);
