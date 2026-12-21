// @vitest-environment node
import { Address, Keypair, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";

import { server as rpcServer } from "../../../server/src/chain/network";
import { signForAccount } from "../../../server/src/chain/smartAccount";
import { checkBetEntries, checkWithdrawEntries, demoSigner, signEntries } from "./sign";

// Testnet ids from deployments/testnet.json and the e2e run.
const MARKETS = "CCNCYR3HAXGBDKMGRXKHDKE3IJQS2XITRZWVK6LH3CADPWSZ42SDFL56";
const USDC = "CCA6GQSMZNUBBYQL2VQBKRV4NUG7XYDE3K4JZZFERPYO2W6AEHFQRTPC";
const ME = "CDLYDOUB36KJTKQ4E7YIZIIYQGJGVYD77FZAHC6BKCJPUV2SNS22BWKH";
const OTHER = "CCQREETT7UHWERSX4ZXXTZH4T33ISL4V4TDULVD3UMXK4J4K5LXLZL2E";
const USD = 10_000_000n;

const side = (s: string) => xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(s)]);
const i128 = (v: bigint) => nativeToScVal(v, { type: "i128" });
const call = (contract: string, fn: string, args: xdr.ScVal[], subs: xdr.SorobanAuthorizedInvocation[] = []) =>
  new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({ contractAddress: new Address(contract).toScAddress(), functionName: fn, args }),
    ),
    subInvocations: subs,
  });

/** An auth entry shaped like the one simulation returns for markets.buy. */
function betEntry(o: { buyer?: string; contract?: string; fn?: string; s?: string; amount?: bigint; payTo?: string; payAmount?: bigint } = {}) {
  const amount = o.amount ?? 10n * USD;
  const buyer = new Address(o.buyer ?? ME).toScVal();
  const transfer = call(USDC, "transfer", [buyer, new Address(o.payTo ?? MARKETS).toScVal(), i128(o.payAmount ?? amount)]);
  const root = call(o.contract ?? MARKETS, o.fn ?? "buy", [buyer, xdr.ScVal.scvBytes(Buffer.alloc(32, 9)), side(o.s ?? "Yes"), i128(amount), i128(9n * USD)], [transfer]);
  const creds = new xdr.SorobanAddressCredentials({
    address: new Address(o.buyer ?? ME).toScAddress(),
    nonce: xdr.Int64.fromString("42"),
    signatureExpirationLedger: 0,
    signature: xdr.ScVal.scvVoid(),
  });
  return new xdr.SorobanAuthorizationEntry({ credentials: xdr.SorobanCredentials.sorobanCredentialsAddressV2(creds), rootInvocation: root }).toXDR("base64");
}

const intent = { account: ME, markets: MARKETS, token: USDC, side: "yes" as const, amount: 10n * USD };

afterEach(() => vi.restoreAllMocks());

describe("signing a bet in the browser", () => {
  it("accepts_exactly_the_bet_on_screen", () => {
    expect(checkBetEntries([betEntry()], intent)).toHaveLength(1);
  });

  it("refuses_anything_else", () => {
    // The browser signs only what the user sees: a server can't slip in a different call.
    const cases: [string, string][] = [
      ["other contract", betEntry({ contract: OTHER })],
      ["other function", betEntry({ fn: "withdraw" })],
      ["other side", betEntry({ s: "No" })],
      ["other amount", betEntry({ amount: 400n * USD })],
      ["pays someone else", betEntry({ payTo: OTHER })],
      ["pays more", betEntry({ payAmount: 400n * USD })],
      ["bets for another account", betEntry({ buyer: OTHER })],
    ];
    for (const [what, e] of cases) expect(() => checkBetEntries([e], intent), what).toThrow();
    expect(() => checkBetEntries([], intent)).toThrow(); // nothing to sign is suspicious too
  });

  it("browser_signature_matches_the_server_signer", async () => {
    const kp = Keypair.random();
    const entries = [betEntry()];
    const web = await signEntries(checkBetEntries(entries, intent), ME, demoSigner(kp), 1000);
    vi.spyOn(rpcServer, "getLatestLedger").mockResolvedValue({ sequence: 940 } as never);
    const srv = await signForAccount(entries.map((e) => xdr.SorobanAuthorizationEntry.fromXDR(e, "base64")), ME, kp, 60);
    expect(web).toEqual(srv.map((e) => e.toXDR("base64")));
  });

  it("withdrawal_is_signed_only_for_the_amount_and_address_on_screen", () => {
    const DEST = "GBE3MF3N3HYENPEAEBRYK3DXUQUAV6WIMSW6EQZNQWVZ64W6GV6U435D";
    const w = { account: ME, token: USDC, to: DEST, amount: 25n * USD };
    const entry = (o: { contract?: string; fn?: string; to?: string; amount?: bigint; extra?: boolean } = {}) => {
      const me = new Address(ME).toScVal();
      const sub = o.extra ? [call(MARKETS, "buy", [me])] : [];
      const root = call(o.contract ?? USDC, o.fn ?? "transfer", [me, new Address(o.to ?? DEST).toScVal(), i128(o.amount ?? 25n * USD)], sub);
      const creds = new xdr.SorobanAddressCredentials({ address: new Address(ME).toScAddress(), nonce: xdr.Int64.fromString("1"), signatureExpirationLedger: 0, signature: xdr.ScVal.scvVoid() });
      return new xdr.SorobanAuthorizationEntry({ credentials: xdr.SorobanCredentials.sorobanCredentialsAddressV2(creds), rootInvocation: root }).toXDR("base64");
    };
    expect(checkWithdrawEntries([entry()], w)).toHaveLength(1);
    for (const [what, e] of [
      ["other address", entry({ to: OTHER })],
      ["other amount", entry({ amount: 999n * USD })],
      ["other token", entry({ contract: MARKETS })],
      ["other function", entry({ fn: "approve" })],
      ["extra calls", entry({ extra: true })],
    ] as const) {
      expect(() => checkWithdrawEntries([e], w), what).toThrow();
    }
  });
});
