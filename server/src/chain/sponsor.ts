// Fee sponsor: wraps a user's signed auth entries in a transaction our sponsor account pays for.
// It pays only for allowlisted calls and under rate limits (eng review R6), so nobody can drain it.
import { Address, Keypair, Operation, TransactionBuilder, rpc, xdr, type Transaction } from "@stellar/stellar-sdk";

import { ContractCallError } from "./errors.js";
import { PASSPHRASE, buildTx, server as defaultRpc } from "./network.js";

/** Contract functions a user may have the sponsor pay for. House and resolver calls are excluded. */
const USER_FUNCTIONS = new Set(["buy", "payout"]);

/** `token`, when set, is the test USD contract: the sponsor pays for its transfer (withdrawals). */
export type Allow = { markets: string; accountWasmHash: string; token?: string };

/** True only for user calls on our markets contract, a test USD transfer, or creating a smart account from our wasm. */
export function checkAllowlist(fn: xdr.HostFunction, allow: Allow): boolean {
  if (fn.type === "hostFunctionTypeInvokeContract") {
    const c = fn.invokeContract;
    const target = Address.fromScAddress(c.contractAddress).toString();
    const name = String(c.functionName);
    if (allow.token && target === allow.token) return name === "transfer";
    return target === allow.markets && USER_FUNCTIONS.has(name);
  }
  if (fn.type === "hostFunctionTypeCreateContractV2" || fn.type === "hostFunctionTypeCreateContract") {
    const args = fn.type === "hostFunctionTypeCreateContractV2" ? fn.createContractV2 : fn.createContract;
    const exe = args.executable;
    if (exe.type !== "contractExecutableWasm") return false;
    // SDK 17 types omit the encoding argument that Hash.toString accepts at runtime.
    const hex = (exe.wasmHash as unknown as { toString(enc: "hex"): string }).toString("hex");
    return hex === allow.accountWasmHash;
  }
  return false;
}

export type Caller = { userId?: string; ip?: string; system?: boolean };

const HOUR = 60 * 60 * 1000;
const LIMITS = { user: 30, ip: 60, system: 600 } as const;

/** Sliding one-hour windows: 30 per user, 60 per IP, and a separate 600 for demo/system accounts. */
export class SponsorGuard {
  private hits = new Map<string, number[]>();
  constructor(private now: () => number = Date.now) {}

  private within(key: string, limit: number): boolean {
    const t = this.now();
    const list = (this.hits.get(key) ?? []).filter((x) => t - x < HOUR);
    this.hits.set(key, list);
    return list.length < limit;
  }

  private record(key: string) {
    this.hits.get(key)!.push(this.now());
  }

  /** Spend one sponsored transaction for this caller, or return false if over a limit. */
  take(c: Caller): boolean {
    if (c.system) {
      if (!this.within("system", LIMITS.system)) return false;
      this.record("system");
      return true;
    }
    const keys: [string, number][] = [];
    if (c.userId) keys.push([`u:${c.userId}`, LIMITS.user]);
    if (c.ip) keys.push([`ip:${c.ip}`, LIMITS.ip]);
    if (keys.length === 0 || !keys.every(([k, l]) => this.within(k, l))) return false;
    keys.forEach(([k]) => this.record(k));
    return true;
  }
}

export class SponsorRefused extends Error {}

/** Wait for a submitted transaction. Throws on failure or after `timeoutMs` (default 60 s). */
export async function pollUntilIncluded(
  hash: string,
  opts: { rpc?: Pick<rpc.Server, "getTransaction">; timeoutMs?: number; intervalMs?: number } = {},
) {
  const client = opts.rpc ?? defaultRpc;
  const timeoutMs = opts.timeoutMs ?? 60_000;
  const intervalMs = opts.intervalMs ?? 1_500;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await client.getTransaction(hash);
    if (res.status === rpc.Api.GetTransactionStatus.SUCCESS) return res;
    if (res.status === rpc.Api.GetTransactionStatus.FAILED) throw new Error(`tx ${hash} failed on-chain`);
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`tx ${hash} not included after ${Math.round(timeoutMs / 1000)} s`);
}

/**
 * Pay for and submit a user's call. `signedAuth` are the user's signed auth entries (base64 XDR,
 * signed in the browser or by the demo wallet); `fn` is the host function they signed for.
 */
export async function submitSponsored(
  deps: { sponsor: Keypair; allow: Allow; guard: SponsorGuard; rpc?: rpc.Server },
  signedAuth: string[],
  fn: xdr.HostFunction,
  caller: Caller,
): Promise<{ hash: string; returnValue?: xdr.ScVal }> {
  if (!checkAllowlist(fn, deps.allow)) throw new SponsorRefused("this call is not sponsored");
  if (!deps.guard.take(caller)) throw new SponsorRefused("too many sponsored transactions, try again later");
  const client = deps.rpc ?? defaultRpc;
  const auth = signedAuth.map((a) => xdr.SorobanAuthorizationEntry.fromXDR(a, "base64"));
  const tx = await buildTx(deps.sponsor.publicKey(), Operation.invokeHostFunction({ func: fn, auth }));
  const sim = await client.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new ContractCallError(sim.error);
  const normalized = TransactionBuilder.fromXDR(tx.toXDR(), PASSPHRASE) as Transaction;
  const ready = rpc.assembleTransaction(normalized, sim).build();
  ready.sign(deps.sponsor);
  const sent = await client.sendTransaction(ready);
  if (sent.status === "ERROR") throw new Error("the network rejected the transaction");
  const done = await pollUntilIncluded(sent.hash, { rpc: client });
  return { hash: sent.hash, returnValue: (done as rpc.Api.GetSuccessfulTransactionResponse).returnValue };
}
