// Full server flow against Stellar testnet, in-process: sign up (real faucet mint), circle, draft,
// open the market on-chain, quote, prepare, sign with the wallet key, sponsored submit, then the
// indexer reads the bet back from the chain, publishes live odds, and the ledger shows it.
import { Address, Keypair, nativeToScVal, scValToNative, xdr } from "@stellar/stellar-sdk";
import { readFileSync } from "node:fs";

import { buildApp } from "../server/src/app.js";
import { Indexer } from "../server/src/chain/indexer.js";
import { call, invokeAs } from "../server/src/chain/invoke.js";
import { loadOrCreateKeys } from "../server/src/chain/keys.js";
import * as onchain from "../server/src/chain/markets.js";
import { server as rpc, simulateRead } from "../server/src/chain/network.js";
import { ACCOUNT_WASM_HASH, deployWallet, signForAccount, walletSigner } from "../server/src/chain/smartAccount.js";
import { SponsorGuard } from "../server/src/chain/sponsor.js";
import { loadConfig } from "../server/src/config.js";
import { createDb } from "../server/src/db/client.js";
import { insertDraft } from "../server/src/markets/service.js";
import { Hub, type StreamEvent } from "../server/src/stream/hub.js";

const dep = JSON.parse(readFileSync("deployments/testnet.json", "utf8"));
const keys = loadOrCreateKeys();
const { db, close } = await createDb({ memory: true });
const hub = new Hub();
const ctx: onchain.ChainCtx = {
  markets: dep.markets,
  house: keys.house,
  resolver: keys.resolver,
  sponsor: keys.sponsor,
  allow: { markets: dep.markets, accountWasmHash: ACCOUNT_WASM_HASH },
  guard: new SponsorGuard(),
};
const app = buildApp({
  db,
  hub,
  config: loadConfig({ NODE_ENV: "test" }),
  chain: {
    createWallet: async (signer) => (await deployWallet(keys.sponsor, walletSigner(signer))).address,
    mintTestUsd: async (to, amount) => (await invokeAs(keys.issuer, dep.usdc, "mint", [new Address(to).toScVal(), nativeToScVal(amount, { type: "i128" })])).hash,
  },
  markets: {
    createMarket: (m) => onchain.createMarketOnChain(ctx, m),
    quote: (id, side, amount) => onchain.quote(ctx, id, side, amount),
    priceBps: (id) => onchain.priceBps(ctx, id),
    prepareBuy: (p) => onchain.prepareBuy(ctx, p),
    submitBuy: (a, i, c, hooks) => onchain.submitBuy(ctx, a, i, c, hooks),
    balanceOf: async (a) => BigInt(scValToNative(await simulateRead(keys.sponsor.publicKey(), call(dep.usdc, "balance", [new Address(a).toScVal()])))),
  },
});
const step = (s: string, extra = "") => console.log(`ok   ${s}${extra ? `  ${extra}` : ""}`);
const must = (res: { statusCode: number; body: string }, code: number, what: string) => {
  if (res.statusCode !== code) throw new Error(`${what}: ${res.statusCode} ${res.body}`);
  return JSON.parse(res.body || "{}");
};

const owner = Keypair.random();
// The server deploys the wallet for this signer (sponsor pays), as the web app's sign-up does.
const reg = await app.inject({
  method: "POST",
  url: "/api/accounts/register",
  payload: { handle: `e2e_${Date.now() % 100000}`, signer: { kind: "demo", publicKey: Buffer.from(owner.rawPublicKey()).toString("hex") } },
});
const user = must(reg, 201, "register");
const wallet = { address: user.user.accountAddress as string };
step("wallet created by the server (sponsor paid)", wallet.address);
if (!user.faucet.hash) throw new Error(`faucet: ${user.faucet.error}`);
const cookie = `banter_session=${reg.cookies.find((c) => c.name === "banter_session")!.value}`;
step("signed up, $1,000 test dollars minted", user.faucet.hash);

const circle = must(await app.inject({ method: "POST", url: "/api/circles", headers: { cookie }, payload: { name: "API e2e" } }), 201, "circle");
const draft = await insertDraft(db, {
  circleId: circle.id,
  creatorId: user.user.id,
  question: "API e2e: will this bet settle?",
  kind: "team_win",
  subject: { test: true },
  ruleText: "Test market from scripts/api-e2e.ts.",
  sourceMode: "dual",
  closeAt: new Date(Date.now() + 15 * 60 * 1000),
  liquidity: 1_000n * 10_000_000n,
  p0Bps: 5000,
});
const seen: StreamEvent[] = [];
hub.subscribe([`circle:${circle.id}`], undefined, (e) => seen.push(e));

const market = must(await app.inject({ method: "POST", url: `/api/markets/${draft.id}/create`, headers: { cookie } }), 200, "create");
step("market opened on-chain", market.createdTx);

const amount = (10n * 10_000_000n).toString();
const q = must(await app.inject({ method: "GET", url: `/api/markets/${draft.id}/quote?side=yes&amount=${amount}`, headers: { cookie } }), 200, "quote");
step("quote", `$10 pays $${Number(q.payout) / 1e7}`);

const prep = must(await app.inject({ method: "POST", url: "/api/bets/prepare", headers: { cookie }, payload: { marketId: draft.id, side: "yes", amount } }), 200, "prepare");
const signed = (await signForAccount(prep.authEntries.map((a: string) => xdr.SorobanAuthorizationEntry.fromXDR(a, "base64")), wallet.address, owner)).map((e) => e.toXDR("base64"));
const first = must(await app.inject({ method: "POST", url: "/api/bets/submit", headers: { cookie }, payload: { marketId: draft.id, signedAuth: signed, invocation: prep.invocation } }), 200, "submit");
// Answered when Stellar accepts it; the payout is locked when it confirms a few seconds later.
const settled = async (b: { id: string; hash: string; shares: string | null }) => {
  for (let i = 0; i < 10 && b.shares === null; i++) b = must(await app.inject({ method: "GET", url: `/api/bets/${b.id}`, headers: { cookie } }), 200, "bet result");
  if (b.shares === null) throw new Error(`bet ${b.id} never confirmed`);
  return b as { id: string; hash: string; shares: string };
};
const sub = await settled(first);
step("bet placed with sponsored fee", `${sub.hash}  locked payout $${Number(sub.shares) / 1e7}`);
if (BigInt(sub.shares) < BigInt(prep.minShares)) throw new Error("locked payout below the 95% floor");

const again = await settled(must(await app.inject({ method: "POST", url: "/api/bets/submit", headers: { cookie }, payload: { marketId: draft.id, signedAuth: signed, invocation: prep.invocation } }), 200, "resubmit"));
if (again.hash !== sub.hash) throw new Error("resubmit paid twice");
step("resubmitting the same signature returned the same bet");

const startLedger = (await rpc.getLatestLedger()).sequence - 50;
const ix = new Indexer({ db, hub, rpc, contractId: dep.markets, startLedger, resetCursor: true });
for (let i = 0; i < 15 && !seen.some((e) => e.type === "odds"); i++) {
  await ix.pollOnce();
  if (!seen.some((e) => e.type === "odds")) await new Promise((r) => setTimeout(r, 2000));
}
const odds = seen.find((e) => e.type === "odds");
if (!odds) throw new Error("indexer never saw the bet");
step("indexer read the bet from the chain; live odds published", JSON.stringify(odds.data));

const led = must(await app.inject({ method: "GET", url: "/api/ledger", headers: { cookie } }), 200, "ledger");
step("ledger", led.rows.map((r: any) => `${r.kind} ${r.amount}`).join(", "));
await app.close();
await close();
