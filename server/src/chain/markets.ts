// Typed client for the markets contract. Everything else in the server sees domain types only:
// Buffers, bigints and 'yes' | 'no', never XDR.
import { Address, Keypair, nativeToScVal, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";

import { call, invokeAs, sendAs } from "./invoke.js";
import { buildSimTx, server as defaultRpc, simulateRead } from "./network.js";
import { ContractCallError } from "./errors.js";
import type { LanePool, SendHooks } from "./lanes.js";
import { SponsorGuard, submitSponsored, type Allow, type Signer } from "./sponsor.js";

export type Side = "yes" | "no";
export type Outcome = "yes" | "no" | "void";

const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
export const sideScVal = (s: Side) => xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(cap(s))]);
export const outcomeScVal = (o: Outcome) => xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(cap(o))]);
const bytes = (b: Buffer) => xdr.ScVal.scvBytes(b);
const i128 = (v: bigint) => nativeToScVal(v, { type: "i128" });
const u64 = (v: number) => nativeToScVal(BigInt(v), { type: "u64" });

export function decodeI128(v: xdr.ScVal): bigint {
  return BigInt(scValToNative(v));
}

export function decodePrice(v: xdr.ScVal): { yes: number; no: number } {
  const [yes, no] = scValToNative(v) as [number, number];
  return { yes: Number(yes), no: Number(no) };
}

export type ChainCtx = {
  markets: string;
  house: Keypair;
  resolver: Keypair;
  sponsor: Keypair;
  allow: Allow;
  guard: SponsorGuard;
  /** Accounts that pay for users' bets, so people betting together don't wait in line. */
  pool?: LanePool;
  rpc?: rpc.Server;
};

const read = (ctx: ChainCtx, fn: string, args: xdr.ScVal[]) => simulateRead(ctx.sponsor.publicKey(), call(ctx.markets, fn, args));

export async function createMarketOnChain(
  ctx: ChainCtx,
  m: { onchainId: Buffer; closeTs: number; liquidity: bigint; p0Bps: number; metaHash: Buffer },
  urgent = false,
): Promise<string> {
  const args = [bytes(m.onchainId), u64(m.closeTs), i128(m.liquidity), nativeToScVal(m.p0Bps, { type: "u32" }), bytes(m.metaHash)];
  const sent = ctx.pool ? await sendAs(ctx.pool, ctx.house, call(ctx.markets, "create_market", args), { urgent }) : await invokeAs(ctx.house, ctx.markets, "create_market", args, { urgent });
  return sent.hash;
}

export async function quote(ctx: ChainCtx, onchainId: Buffer, side: Side, amount: bigint): Promise<bigint> {
  return decodeI128(await read(ctx, "quote", [bytes(onchainId), sideScVal(side), i128(amount)]));
}

export async function priceBps(ctx: ChainCtx, onchainId: Buffer): Promise<{ yes: number; no: number }> {
  return decodePrice(await read(ctx, "price_bps", [bytes(onchainId)]));
}

/**
 * Simulate a bet and return what the bettor must sign: the unsigned auth entries and the host
 * function, both base64 XDR. The browser (passkey) or the demo wallet signs the entries.
 */
export async function prepareBuy(
  ctx: ChainCtx,
  p: { buyer: string; onchainId: Buffer; side: Side; amount: bigint; minShares: bigint },
): Promise<{ authEntries: string[]; invocation: string; expirationLedger: number }> {
  const op = call(ctx.markets, "buy", [new Address(p.buyer).toScVal(), bytes(p.onchainId), sideScVal(p.side), i128(p.amount), i128(p.minShares)]);
  const tx = buildSimTx(ctx.sponsor.publicKey(), op);
  const sim = await (ctx.rpc ?? defaultRpc).simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new ContractCallError(sim.error);
  const fn = (op as any).body.invokeHostFunctionOp.hostFunction as xdr.HostFunction;
  // The signature stays valid for about 5 minutes (60 ledgers): long enough to confirm on the device.
  return { authEntries: (sim.result?.auth ?? []).map((a) => a.toXDR("base64")), invocation: fn.toXDR("base64"), expirationLedger: sim.latestLedger + 60 };
}

/** Simulate a test USD transfer from a smart account and return what its owner must sign. */
export async function prepareTransfer(
  ctx: ChainCtx & { token: string },
  t: { from: string; to: string; amount: bigint },
): Promise<{ authEntries: string[]; invocation: string; expirationLedger: number }> {
  const op = call(ctx.token, "transfer", [new Address(t.from).toScVal(), new Address(t.to).toScVal(), i128(t.amount)]);
  const tx = buildSimTx(ctx.sponsor.publicKey(), op);
  const sim = await (ctx.rpc ?? defaultRpc).simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new ContractCallError(sim.error);
  const fn = (op as any).body.invokeHostFunctionOp.hostFunction as xdr.HostFunction;
  return { authEntries: (sim.result?.auth ?? []).map((a) => a.toXDR("base64")), invocation: fn.toXDR("base64"), expirationLedger: sim.latestLedger + 60 };
}

/** Pay for and submit a signed transfer (withdrawal). */
export async function submitTransfer(ctx: ChainCtx, signedAuth: string[], invocation: string, caller: Signer, hooks?: SendHooks): Promise<{ hash: string }> {
  const fn = xdr.HostFunction.fromXDR(invocation, "base64");
  const sent = await submitSponsored({ sponsor: ctx.sponsor, allow: ctx.allow, guard: ctx.guard, pool: ctx.pool }, signedAuth, fn, caller, hooks);
  return { hash: sent.hash };
}

/** Pay for and submit a signed bet. The shares returned are the locked payout. */
export async function submitBuy(ctx: ChainCtx, signedAuth: string[], invocation: string, caller: Signer, hooks?: SendHooks): Promise<{ hash: string; shares: bigint }> {
  const fn = xdr.HostFunction.fromXDR(invocation, "base64");
  const sent = await submitSponsored({ sponsor: ctx.sponsor, allow: ctx.allow, guard: ctx.guard, pool: ctx.pool }, signedAuth, fn, caller, hooks);
  return { hash: sent.hash, shares: sent.returnValue ? decodeI128(sent.returnValue) : 0n };
}

/** What became of a transaction we sent earlier, by its hash. */
export async function txOutcome(ctx: ChainCtx, hash: string) {
  const res = await (ctx.rpc ?? defaultRpc).getTransaction(hash);
  if (res.status === rpc.Api.GetTransactionStatus.SUCCESS) {
    const v = res.returnValue;
    return { status: "success" as const, shares: v?.type === "scvI128" ? decodeI128(v) : undefined };
  }
  if (res.status === rpc.Api.GetTransactionStatus.FAILED) return { status: "failed" as const };
  const at = (seconds: number | string) => new Date(Number(seconds) * 1000);
  return { status: "missing" as const, ledgerTime: at(res.latestLedgerCloseTime), from: at(res.oldestLedgerCloseTime) };
}

export async function resolveOnChain(ctx: ChainCtx, onchainId: Buffer, outcome: Outcome, evidenceHash: Buffer): Promise<string> {
  return (await invokeAs(ctx.resolver, ctx.markets, "resolve", [bytes(onchainId), outcomeScVal(outcome), bytes(evidenceHash)])).hash;
}

export async function payoutOnChain(ctx: ChainCtx, onchainId: Buffer, users: string[]): Promise<string> {
  const list = xdr.ScVal.scvVec(users.map((u) => new Address(u).toScVal()));
  return (await invokeAs(ctx.sponsor, ctx.markets, "payout", [bytes(onchainId), list])).hash;
}

export async function setCloseOnChain(ctx: ChainCtx, onchainId: Buffer, closeTs: number): Promise<string> {
  return (await invokeAs(ctx.house, ctx.markets, "set_close", [bytes(onchainId), u64(closeTs)])).hash;
}
