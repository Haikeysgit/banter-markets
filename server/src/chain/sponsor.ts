// Fee sponsor: wraps a user's signed auth entries in a transaction our sponsor account pays for.
// It pays only for allowlisted calls and under rate limits (eng review R6), so nobody can drain it.
import { Address, Keypair, Operation, xdr } from "@stellar/stellar-sdk";

import type { LanePool } from "./lanes.js";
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

/**
 * Pay for and submit a user's call. `signedAuth` are the user's signed auth entries (base64 XDR,
 * signed in the browser or by the demo wallet); `fn` is the host function they signed for.
 */
export async function submitSponsored(
  deps: { sponsor: Keypair; allow: Allow; guard: SponsorGuard; pool?: LanePool },
  signedAuth: string[],
  fn: xdr.HostFunction,
  caller: Caller,
  onSent?: (hash: string) => void,
): Promise<{ hash: string; returnValue?: xdr.ScVal }> {
  if (!checkAllowlist(fn, deps.allow)) throw new SponsorRefused("this call is not sponsored");
  if (!deps.guard.take(caller)) throw new SponsorRefused("too many sponsored transactions, try again later");
  const auth = signedAuth.map((a) => xdr.SorobanAuthorizationEntry.fromXDR(a, "base64"));
  const op = Operation.invokeHostFunction({ func: fn, auth });
  // Any of our accounts can pay: the user's signature is on the call, not on the transaction.
  const { hash, result } = await (deps.pool ?? laneFor(deps.sponsor)).send(op, { onSent, urgent: !caller.system });
  return { hash, returnValue: result.returnValue };
}
