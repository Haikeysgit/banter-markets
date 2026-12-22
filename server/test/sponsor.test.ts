import { Address, Keypair, Operation, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";

import { SponsorRefused } from "../src/chain/errors.js";
import { LIMITS, SponsorGuard, checkAllowlist, submitSponsored } from "../src/chain/sponsor.js";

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
  it("sponsor_rate_limits_per_user_and_says_when_to_come_back", () => {
    let now = 0;
    const g = new SponsorGuard(() => now);
    for (let i = 0; i < LIMITS.user; i++) expect(g.take({ userId: "u1", ip: `1.1.1.${i}` })).toBe(true);
    now += 48 * 60_000;
    expect(g.take({ userId: "u1", ip: "9.9.9.9" })).toBe(false);
    expect(g.waitMs({ userId: "u1", ip: "9.9.9.9" })).toBe(12 * 60_000);
    expect(g.take({ userId: "u2", ip: "9.9.9.9" })).toBe(true); // other users unaffected
    now += 12 * 60_000;
    expect(g.take({ userId: "u1", ip: "9.9.9.9" })).toBe(true); // window rolled over
  });

  it("a_house_full_of_friends_can_sign_up_and_bet_together", () => {
    // Twenty friends on one wifi: a wallet each, then 20 bets each in the hour.
    const g = new SponsorGuard(() => 0);
    for (let i = 0; i < 20; i++) expect(g.take({ ip: "5.5.5.5", newWallet: true })).toBe(true);
    for (let i = 0; i < 400; i++) expect(g.take({ userId: `u${i % 20}`, ip: "5.5.5.5" })).toBe(true);
  });

  it("sponsor_rate_limits_per_ip", () => {
    const g = new SponsorGuard(() => 0);
    for (let i = 0; i < LIMITS.ip; i++) expect(g.take({ userId: `u${i}`, ip: "5.5.5.5" })).toBe(true);
    expect(g.take({ userId: "fresh", ip: "5.5.5.5" })).toBe(false);
    for (let i = 0; i < LIMITS.wallet; i++) expect(g.take({ ip: "5.5.5.5", newWallet: true })).toBe(true);
    expect(g.take({ ip: "5.5.5.5", newWallet: true })).toBe(false);
  });

  it("demo_and_system_accounts_use_their_own_budget", () => {
    const g = new SponsorGuard(() => 0);
    for (let i = 0; i < 600; i++) expect(g.take({ system: true })).toBe(true);
    expect(g.take({ system: true })).toBe(false);
    expect(g.take({ userId: "real", ip: "1.2.3.4" })).toBe(true); // users are not starved
  });
});

describe("whose money a sponsored call may move", () => {
  const ME = "CDA6POREAZIKWXTPUGKQJHIXJNDLU672D4KK2COHQNHHWJE2QJLH7ZFV";
  const root = new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({ contractAddress: new Address(MARKETS).toScAddress(), functionName: "buy", args: [] }),
    ),
    subInvocations: [],
  });
  const by = (account: string) =>
    new xdr.SorobanAddressCredentials({ address: new Address(account).toScAddress(), nonce: xdr.Int64.fromString("1"), signatureExpirationLedger: 0, signature: xdr.ScVal.scvVoid() });
  const entry = (credentials: xdr.SorobanCredentials) => new xdr.SorobanAuthorizationEntry({ credentials, rootInvocation: root }).toXDR("base64");
  const sent: string[] = [];
  const pool = { send: async () => (sent.push("sent"), { hash: "h", result: {} }) } as never;
  const submit = (auth: string[]) =>
    submitSponsored({ sponsor: Keypair.random(), allow: { markets: MARKETS, accountWasmHash: ACCOUNT_WASM }, guard: new SponsorGuard(), pool }, auth, invoke(MARKETS, "buy"), { userId: "u", account: ME });

  it("takes_only_the_bettors_own_signature", async () => {
    sent.length = 0;
    await submit([entry(xdr.SorobanCredentials.sorobanCredentialsAddress(by(ME)))]);
    await submit([entry(xdr.SorobanCredentials.sorobanCredentialsAddressV2(by(ME)))]);
    expect(sent).toHaveLength(2);
  });

  it("refuses_our_paying_account_or_anyone_elses_as_the_signer", async () => {
    sent.length = 0;
    // Source-account credentials would mean "whoever pays the fee agrees": that's us.
    for (const auth of [[entry(xdr.SorobanCredentials.sorobanCredentialsSourceAccount())], [entry(xdr.SorobanCredentials.sorobanCredentialsAddress(by(OTHER)))], [], ["not xdr"]]) {
      await expect(submit(auth)).rejects.toBeInstanceOf(SponsorRefused);
    }
    expect(sent).toHaveLength(0);
  });
});
