import { Address, Keypair, Operation, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { describe, expect, it, vi } from "vitest";

import { SponsorGuard, checkAllowlist, pollUntilIncluded } from "../src/chain/sponsor.js";

const MARKETS = "CCNCYR3HAXGBDKMGRXKHDKE3IJQS2XITRZWVK6LH3CADPWSZ42SDFL56";
const OTHER = "CCA6GQSMZNUBBYQL2VQBKRV4NUG7XYDE3K4JZZFERPYO2W6AEHFQRTPC";
const ACCOUNT_WASM = "c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1";

function invoke(contract: string, fn: string): xdr.HostFunction {
  const op = Operation.invokeContractFunction({ contract, function: fn, args: [nativeToScVal(1, { type: "i128" })] });
  return (op as any).body.invokeHostFunctionOp.hostFunction;
}

describe("sponsor allowlist", () => {
  const allow = { markets: MARKETS, accountWasmHash: ACCOUNT_WASM };

  it("sponsor_pays_for_bets_on_our_contract", () => {
    expect(checkAllowlist(invoke(MARKETS, "buy"), allow)).toBe(true);
  });

  it("sponsor_pays_for_test_usd_transfers_only", () => {
    // Withdrawals: the token's transfer, nothing else on it.
    const withToken = { ...allow, token: OTHER };
    expect(checkAllowlist(invoke(OTHER, "transfer"), withToken)).toBe(true);
    for (const fn of ["approve", "burn", "transfer_from", "mint", "set_admin"]) expect(checkAllowlist(invoke(OTHER, fn), withToken), fn).toBe(false);
    expect(checkAllowlist(invoke(OTHER, "transfer"), allow)).toBe(false); // no token configured, no transfers
  });

  it("sponsor_refuses_non_allowlisted_calls", () => {
    expect(checkAllowlist(invoke(OTHER, "transfer"), allow)).toBe(false); // any other contract
    expect(checkAllowlist(invoke(MARKETS, "create_market"), allow)).toBe(false); // house-only call
    expect(checkAllowlist(invoke(MARKETS, "resolve"), allow)).toBe(false); // resolver-only call
  });

  it("sponsor_pays_for_smart_account_creation_only_with_our_wasm", () => {
    const create = (hashHex: string) => {
      const op = Operation.createCustomContract({
        address: new Address(Keypair.random().publicKey()),
        wasmHash: Buffer.from(hashHex, "hex"),
      });
      return (op as any).body.invokeHostFunctionOp.hostFunction;
    };
    expect(checkAllowlist(create(ACCOUNT_WASM), allow)).toBe(true);
    expect(checkAllowlist(create("00".repeat(32)), allow)).toBe(false);
  });
});

describe("sponsor guard", () => {
  it("sponsor_rate_limits_per_user", () => {
    let now = 0;
    const g = new SponsorGuard(() => now);
    for (let i = 0; i < 30; i++) expect(g.take({ userId: "u1", ip: `1.1.1.${i}` })).toBe(true);
    expect(g.take({ userId: "u1", ip: "9.9.9.9" })).toBe(false);
    expect(g.take({ userId: "u2", ip: "9.9.9.9" })).toBe(true); // other users unaffected
    now += 60 * 60 * 1000;
    expect(g.take({ userId: "u1", ip: "9.9.9.9" })).toBe(true); // window rolled over
  });

  it("sponsor_rate_limits_per_ip", () => {
    const g = new SponsorGuard(() => 0);
    for (let i = 0; i < 60; i++) expect(g.take({ userId: `u${i}`, ip: "5.5.5.5" })).toBe(true);
    expect(g.take({ userId: "fresh", ip: "5.5.5.5" })).toBe(false);
  });

  it("demo_and_system_accounts_use_their_own_budget", () => {
    const g = new SponsorGuard(() => 0);
    for (let i = 0; i < 600; i++) expect(g.take({ system: true })).toBe(true);
    expect(g.take({ system: true })).toBe(false);
    expect(g.take({ userId: "real", ip: "1.2.3.4" })).toBe(true); // users are not starved
  });
});

describe("poll", () => {
  it("sponsor_poll_times_out_after_60s", async () => {
    vi.useFakeTimers();
    const rpc = { getTransaction: vi.fn(async () => ({ status: "NOT_FOUND" })) };
    const p = pollUntilIncluded("abc", { rpc: rpc as any });
    const caught = p.catch((e: Error) => e);
    await vi.advanceTimersByTimeAsync(61_000);
    const err = await caught;
    expect(String(err)).toMatch(/not included after 60 s/);
    expect(rpc.getTransaction.mock.calls.length).toBeGreaterThan(10);
    vi.useRealTimers();
  });

  it("poll_returns_on_success_and_throws_on_failure", async () => {
    const ok = { getTransaction: vi.fn(async () => ({ status: "SUCCESS", ledger: 7 })) };
    await expect(pollUntilIncluded("h", { rpc: ok as any, intervalMs: 1 })).resolves.toMatchObject({ status: "SUCCESS" });
    const bad = { getTransaction: vi.fn(async () => ({ status: "FAILED" })) };
    await expect(pollUntilIncluded("h", { rpc: bad as any, intervalMs: 1 })).rejects.toThrow(/failed on-chain/);
  });
});
