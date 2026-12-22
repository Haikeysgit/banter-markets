// Fee sponsor: wraps a user's signed auth entries in a transaction our sponsor account pays for.
// It pays only for allowlisted calls and under rate limits (eng review R6), so nobody can drain it.
import { Address, Keypair, Operation, xdr } from "@stellar/stellar-sdk";

import { SponsorRefused } from "./errors.js";
import type { LanePool, SendHooks } from "./lanes.js";
import { laneFor } from "./network.js";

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

export type Caller = { userId?: string; ip?: string; system?: boolean; newWallet?: boolean };
/** A caller whose own smart account signed the call. */
export type Signer = Caller & { account: string };

const HOUR = 60 * 60 * 1000;
/** Per hour. Friends share a house, an office or a phone network, so one address gets plenty. */
export const LIMITS = { user: 120, ip: 1_000, wallet: 100, system: 600 } as const;

/** Sliding one-hour windows: per user, per IP, for new wallets from one IP, and for our demo friends. */
export class SponsorGuard {
  private hits = new Map<string, number[]>();
  constructor(private now: () => number = Date.now) {}

  private budgets(c: Caller): [string, number][] {
    if (c.system) return [["system", LIMITS.system]];
    if (c.newWallet) return [[`w:${c.ip ?? "unknown"}`, LIMITS.wallet]];
    return [...(c.userId ? ([[`u:${c.userId}`, LIMITS.user]] as [string, number][]) : []), ...(c.ip ? ([[`ip:${c.ip}`, LIMITS.ip]] as [string, number][]) : [])];
  }

  private recent(key: string): number[] {
    const list = (this.hits.get(key) ?? []).filter((x) => this.now() - x < HOUR);
    if (list.length) this.hits.set(key, list);
    else this.hits.delete(key);
    return list;
  }

  /** How long until this caller may go again: 0 is now. */
  waitMs(c: Caller): number {
    return Math.max(
      0,
      ...this.budgets(c).map(([key, limit]) => {
        const list = this.recent(key);
        return list.length < limit ? 0 : list[list.length - limit] + HOUR - this.now();
      }),
    );
  }

  /** Spend one sponsored transaction for this caller, or return false if over a limit. */
  take(c: Caller): boolean {
    const budgets = this.budgets(c);
    if (!budgets.length || this.waitMs(c) > 0) return false;
    for (const [key] of budgets) this.hits.set(key, [...this.recent(key), this.now()]);
    return true;
  }
}

/**
 * The entries must be signed by the caller's own account. Source-account credentials would mean
 * "whoever pays the fee agrees", and that's us; anyone else's account isn't theirs to spend from.
 */
function ownEntries(signedAuth: string[], account: string): xdr.SorobanAuthorizationEntry[] {
  let auth: xdr.SorobanAuthorizationEntry[];
  try {
    auth = signedAuth.map((a) => xdr.SorobanAuthorizationEntry.fromXDR(a, "base64"));
  } catch {
    throw new SponsorRefused("the signature can't be read");
  }
  const mine = auth.every(({ credentials: c }) => {
    const by = c.type === "sorobanCredentialsAddress" ? c.address : c.type === "sorobanCredentialsAddressV2" ? c.addressV2 : undefined;
    return !!by && Address.fromScAddress(by.address).toString() === account;
  });
  if (!auth.length || !mine) throw new SponsorRefused("the call must be signed by the caller's own account");
  return auth;
}

/**
 * Pay for and submit a user's call. `signedAuth` are the user's signed auth entries (base64 XDR,
 * signed in the browser or by the demo wallet); `fn` is the host function they signed for.
 */
export async function submitSponsored(
  deps: { sponsor: Keypair; allow: Allow; guard: SponsorGuard; pool?: LanePool },
  signedAuth: string[],
  fn: xdr.HostFunction,
  caller: Signer,
  hooks: SendHooks = {},
): Promise<{ hash: string; returnValue?: xdr.ScVal }> {
  if (!checkAllowlist(fn, deps.allow)) throw new SponsorRefused("this call is not sponsored");
  const auth = ownEntries(signedAuth, caller.account);
  if (!deps.guard.take(caller)) throw new SponsorRefused("too many sponsored transactions", deps.guard.waitMs(caller));
  const op = Operation.invokeHostFunction({ func: fn, auth });
  // Any of our accounts can pay: the user's signature is on the call, not on the transaction.
  const { hash, result } = await (deps.pool ?? laneFor(deps.sponsor)).send(op, { ...hooks, urgent: !caller.system });
  return { hash, returnValue: result.returnValue };
}
