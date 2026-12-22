// Signing a bet in the browser. The server prepares the transaction, but the browser checks every
// authorization entry before signing: it must be exactly markets.buy for this account, with the
// side and amount on screen, paying only that amount to the markets contract. Anything else is
// refused, so a server can never get a user to sign something they didn't see.
//
// The signature scheme is OpenZeppelin stellar-accounts' "preimage-v1" digest, ported from
// server/src/chain/smartAccount.ts (itself from stellar/smart-account-kit, Apache-2.0); a test
// checks both produce identical bytes.
import { Address, Keypair, buildAuthorizationEntryPreimage, hash, scValToNative, xdr } from "@stellar/stellar-sdk";

export const PASSPHRASE = "Test SDF Network ; September 2015";
export const ED25519_VERIFIER = "CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4";
export const WEBAUTHN_VERIFIER = "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F";

export type BetIntent = { account: string; markets: string; token: string; side: "yes" | "no"; amount: bigint };

/** How a wallet signs: its key as the account stores it, and a function from digest to signature bytes. */
export type WalletSigner = { kind: "demo" | "passkey"; key: xdr.ScVal; sign(digest: Uint8Array): Promise<Uint8Array> };

const sym = (s: string) => xdr.ScVal.scvSymbol(s);
const entry = (key: string, val: xdr.ScVal) => new xdr.ScMapEntry({ key: sym(key), val });

function addressCredentials(c: xdr.SorobanCredentials): xdr.SorobanAddressCredentials {
  switch (c.type) {
    case "sorobanCredentialsAddress":
      return c.address;
    case "sorobanCredentialsAddressV2":
      return c.addressV2;
    case "sorobanCredentialsAddressWithDelegates":
      return c.addressWithDelegates.addressCredentials;
    default:
      throw new Error("This authorization has no account to sign for.");
  }
}

const who = (e: xdr.SorobanAuthorizationEntry) =>
  e.credentials.type === "sorobanCredentialsSourceAccount" ? undefined : Address.fromScAddress(addressCredentials(e.credentials).address).toString();

function contractCall(inv: xdr.SorobanAuthorizedInvocation) {
  const fn = inv.function;
  if (fn.type !== "sorobanAuthorizedFunctionTypeContractFn") throw new Error("Unexpected request to sign: not a contract call.");
  const c = fn.contractFn;
  return { contract: Address.fromScAddress(c.contractAddress).toString(), fn: c.functionName.toString(), args: c.args.map((a) => scValToNative(a)) };
}

const bad = (why: string) => new Error(`Not signed: ${why}. Nothing was charged.`);

/** Decode and check the entries; returns them if, and only if, they are the bet on screen. */
export function checkBetEntries(entriesB64: string[], intent: BetIntent): xdr.SorobanAuthorizationEntry[] {
  const entries = entriesB64.map((e) => xdr.SorobanAuthorizationEntry.fromXDR(e, "base64"));
  const mine = entries.filter((e) => who(e) === intent.account);
  if (!mine.length) throw bad("there was nothing for this wallet to approve");
  if (mine.length !== entries.filter((e) => who(e) !== undefined).length) throw bad("the request was for another account");
  for (const e of mine) {
    const root = contractCall(e.rootInvocation);
    const [buyer, , side, amount] = root.args as [string, unknown, string[], bigint];
    if (root.contract !== intent.markets || root.fn !== "buy") throw bad("the request wasn't for a Banter market");
    if (buyer !== intent.account) throw bad("the request was for another account");
    if (side?.[0]?.toLowerCase() !== intent.side) throw bad("the side didn't match");
    if (BigInt(amount) !== intent.amount) throw bad("the amount didn't match");
    for (const sub of e.rootInvocation.subInvocations) {
      const t = contractCall(sub);
      const [from, to, paid] = t.args as [string, string, bigint];
      if (t.contract !== intent.token || t.fn !== "transfer" || from !== intent.account || to !== intent.markets || BigInt(paid) !== intent.amount) {
        throw bad("the payment didn't match what you picked");
      }
      if (sub.subInvocations.length) throw bad("the payment carried extra calls");
    }
  }
  return entries;
}

export type WithdrawIntent = { account: string; token: string; to: string; amount: bigint };

/** A withdrawal is exactly token.transfer(this account, the address on screen, the amount on screen). */
export function checkWithdrawEntries(entriesB64: string[], w: WithdrawIntent): xdr.SorobanAuthorizationEntry[] {
  const entries = entriesB64.map((e) => xdr.SorobanAuthorizationEntry.fromXDR(e, "base64"));
  const mine = entries.filter((e) => who(e) === w.account);
  if (!mine.length) throw bad("there was nothing for this wallet to approve");
  if (mine.length !== entries.filter((e) => who(e) !== undefined).length) throw bad("the request was for another account");
  for (const e of mine) {
    const t = contractCall(e.rootInvocation);
    const [from, to, amount] = t.args as [string, string, bigint];
    if (t.contract !== w.token || t.fn !== "transfer") throw bad("the request wasn't a test USD transfer");
    if (from !== w.account || to !== w.to || BigInt(amount) !== w.amount) throw bad("the address or amount didn't match");
    if (e.rootInvocation.subInvocations.length) throw bad("the transfer carried extra calls");
  }
  return entries;
}

/** Auth contexts in an entry: the root call plus every nested authorised call. */
function contextCount(inv: xdr.SorobanAuthorizedInvocation): number {
  const t = inv.function.type;
  const self =
    t === "sorobanAuthorizedFunctionTypeContractFn" || t === "sorobanAuthorizedFunctionTypeCreateContractHostFn" || t === "sorobanAuthorizedFunctionTypeCreateContractV2HostFn" ? 1 : 0;
  return self + inv.subInvocations.reduce((n, s) => n + contextCount(s), 0);
}

/** sha256(ScMap{account, context_rule_ids, signature_payload}): what the wallet's signer signs. */
export function authDigest(account: string, signaturePayload: Uint8Array, ruleIds: number[]): Uint8Array {
  const preimage = xdr.ScVal.scvMap([
    entry("account", new Address(account).toScVal()),
    entry("context_rule_ids", xdr.ScVal.scvVec(ruleIds.map((id) => xdr.ScVal.scvU32(id)))),
    entry("signature_payload", xdr.ScVal.scvBytes(Buffer.from(signaturePayload))),
  ]);
  return hash(preimage.toXdr());
}

function withSignature(e: xdr.SorobanAuthorizationEntry, expiration: number, signature: xdr.ScVal) {
  const cur = addressCredentials(e.credentials);
  const next = new xdr.SorobanAddressCredentials({ address: cur.address, nonce: cur.nonce, signatureExpirationLedger: expiration, signature });
  let creds: xdr.SorobanCredentials;
  switch (e.credentials.type) {
    case "sorobanCredentialsAddress":
      creds = xdr.SorobanCredentials.sorobanCredentialsAddress(next);
      break;
    case "sorobanCredentialsAddressV2":
      creds = xdr.SorobanCredentials.sorobanCredentialsAddressV2(next);
      break;
    default:
      throw new Error(`Unsupported credentials: ${e.credentials.type}`);
  }
  return new xdr.SorobanAuthorizationEntry({ credentials: creds, rootInvocation: e.rootInvocation });
}

/** Sign this account's entries (rule 0 for every context), valid until `expiration`. */
export async function signEntries(entries: xdr.SorobanAuthorizationEntry[], account: string, signer: WalletSigner, expiration: number): Promise<string[]> {
  const out: string[] = [];
  for (const e of entries) {
    if (who(e) !== account) {
      out.push(e.toXDR("base64"));
      continue;
    }
    const ruleIds = new Array(contextCount(e.rootInvocation)).fill(0);
    // The SDK builds the right preimage for each credential version (V2 binds the address too).
    const preimage = buildAuthorizationEntryPreimage(e, expiration, PASSPHRASE);
    const sig = await signer.sign(authDigest(account, hash(preimage.toXdr()), ruleIds));
    const payload = xdr.ScVal.scvMap([
      entry("context_rule_ids", xdr.ScVal.scvVec(ruleIds.map((id) => xdr.ScVal.scvU32(id)))),
      entry("signers", xdr.ScVal.scvMap([new xdr.ScMapEntry({ key: signer.key, val: xdr.ScVal.scvBytes(Buffer.from(sig)) })])),
    ]);
    out.push(withSignature(e, expiration, payload).toXDR("base64"));
  }
  return out;
}

/** External(verifier, key data) as the smart account stores its signer. */
export const externalKey = (verifier: string, keyData: Uint8Array) =>
  xdr.ScVal.scvVec([sym("External"), new Address(verifier).toScVal(), xdr.ScVal.scvBytes(Buffer.from(keyData))]);

/** The in-browser Ed25519 key for devices without passkeys ("demo wallet"). */
export function demoSigner(kp: Keypair): WalletSigner {
  return { kind: "demo", key: externalKey(ED25519_VERIFIER, kp.rawPublicKey()), sign: async (d) => kp.sign(Buffer.from(d)) };
}
