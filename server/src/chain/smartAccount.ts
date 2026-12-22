// Smart-account (OpenZeppelin stellar-accounts v0.8.0) deploy and auth-entry signing for an
// External Ed25519 signer. Used by the demo wallet and the testnet scripts; passkeys sign in
// the browser with the same digest.
//
// The digest and payload encodings are adapted from stellar/smart-account-kit 0.11.1
// (src/kit/auth-payload.ts), Apache-2.0, and match the call sequence proven on testnet in
// docs/spikes/S1.md.
import {
  Address,
  Keypair,
  Operation,
  StrKey,
  buildAuthorizationEntryPreimage,
  hash,
  xdr,
} from "@stellar/stellar-sdk";
import { randomBytes } from "node:crypto";

import { PASSPHRASE, server, submitOp } from "./network.js";

/** stellar-accounts v0.8.0 account wasm (preimage-v1 digest scheme). */
export const ACCOUNT_WASM_HASH = "c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1";
/** Testnet Ed25519 verifier contract. */
export const ED25519_VERIFIER = "CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4";

const sym = (s: string) => xdr.ScVal.scvSymbol(s);
const entry = (key: string, val: xdr.ScVal) => new xdr.ScMapEntry({ key: sym(key), val });

/** External signer key: Vec[Symbol("External"), verifier, pubkey bytes]. */
export function externalSigner(pubkey: Uint8Array): xdr.ScVal {
  return xdr.ScVal.scvVec([
    sym("External"),
    new Address(ED25519_VERIFIER).toScVal(),
    xdr.ScVal.scvBytes(Buffer.from(pubkey)),
  ]);
}

/** Testnet WebAuthn (passkey, P-256) verifier from OpenZeppelin stellar-accounts, as deployed for smart-account-kit. */
export const WEBAUTHN_VERIFIER = "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F";

/**
 * A user's signer as the smart account stores it: External(verifier, key data). Passkey key data
 * is the 65-byte public key followed by the credential id bytes (smart-account-kit's layout).
 */
export function walletSigner(s: { kind: "passkey"; publicKey: string; credentialId: string } | { kind: "demo"; publicKey: string }): xdr.ScVal {
  const pub = Buffer.from(s.publicKey, "hex");
  const [verifier, keyData] = s.kind === "passkey" ? [WEBAUTHN_VERIFIER, Buffer.concat([pub, Buffer.from(s.credentialId, "base64url")])] : [ED25519_VERIFIER, pub];
  return xdr.ScVal.scvVec([sym("External"), new Address(verifier).toScVal(), xdr.ScVal.scvBytes(keyData)]);
}

/** Each signer has one wallet address, known before it's deployed: deploying again can't make a second. */
const walletSalt = (signer: xdr.ScVal) => Buffer.from(hash(Buffer.concat([Buffer.from("banter wallet v1"), Buffer.from(signer.toXdr())])));

export function walletAddress(payer: string, signer: xdr.ScVal): string {
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: hash(Buffer.from(PASSPHRASE)) as any,
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
        new xdr.ContractIdPreimageFromAddress({ address: new Address(payer).toScAddress(), salt: walletSalt(signer) as any }),
      ),
    }),
  );
  return StrKey.encodeContract(Buffer.from(hash(Buffer.from(preimage.toXdr()))));
}

/** Deploy a smart account whose only signer is `signer`. `payer` (the sponsor) pays the fee. Safe to repeat. */
export async function deployWallet(payer: Keypair, signer: xdr.ScVal, send: (op: xdr.Operation) => Promise<{ hash: string }> = (op) => submitOp(payer, op)): Promise<{ address: string; hash?: string }> {
  const address = walletAddress(payer.publicKey(), signer);
  try {
    const sent = await send(
      Operation.createCustomContract({
        address: new Address(payer.publicKey()),
        wasmHash: Buffer.from(ACCOUNT_WASM_HASH, "hex"),
        salt: walletSalt(signer),
        constructorArgs: [xdr.ScVal.scvVec([signer]), xdr.ScVal.scvMap([])],
      }),
    );
    return { address, hash: sent.hash };
  } catch (e) {
    if (/ExistingValue|already exists/i.test(String(e))) return { address }; // an earlier try did land
    throw e;
  }
}

/** Deploy a smart account whose only signer is `owner`'s Ed25519 key. `payer` pays the fee. */
export async function deploySmartAccount(payer: Keypair, owner: Keypair): Promise<{ address: string; hash: string }> {
  const sent = await submitOp(
    payer,
    Operation.createCustomContract({
      address: new Address(payer.publicKey()),
      wasmHash: Buffer.from(ACCOUNT_WASM_HASH, "hex"),
      salt: randomBytes(32),
      constructorArgs: [xdr.ScVal.scvVec([externalSigner(owner.rawPublicKey())]), xdr.ScVal.scvMap([])],
    }),
  );
  return { address: Address.fromScVal(sent.result.returnValue!).toString(), hash: sent.hash };
}

function addressCredentials(c: xdr.SorobanCredentials): xdr.SorobanAddressCredentials {
  switch (c.type) {
    case "sorobanCredentialsAddress":
      return c.address;
    case "sorobanCredentialsAddressV2":
      return c.addressV2;
    case "sorobanCredentialsAddressWithDelegates":
      return c.addressWithDelegates.addressCredentials;
    default:
      throw new Error(`credentials carry no address: ${c.type}`);
  }
}

/** Copy of `entry` with new expiration and signature, keeping its credential variant. */
function withSignature(e: xdr.SorobanAuthorizationEntry, expiration: number, signature: xdr.ScVal) {
  const cur = addressCredentials(e.credentials);
  const next = new xdr.SorobanAddressCredentials({
    address: cur.address,
    nonce: cur.nonce,
    signatureExpirationLedger: expiration,
    signature,
  });
  let creds: xdr.SorobanCredentials;
  switch (e.credentials.type) {
    case "sorobanCredentialsAddress":
      creds = xdr.SorobanCredentials.sorobanCredentialsAddress(next);
      break;
    case "sorobanCredentialsAddressV2":
      creds = xdr.SorobanCredentials.sorobanCredentialsAddressV2(next);
      break;
    case "sorobanCredentialsAddressWithDelegates":
      creds = xdr.SorobanCredentials.sorobanCredentialsAddressWithDelegates(
        new xdr.SorobanAddressCredentialsWithDelegates({
          addressCredentials: next,
          delegates: e.credentials.addressWithDelegates.delegates,
        }),
      );
      break;
    default:
      throw new Error(`unsupported credentials: ${e.credentials.type}`);
  }
  return new xdr.SorobanAuthorizationEntry({ credentials: creds, rootInvocation: e.rootInvocation });
}

/** Number of auth contexts in an entry: the root call plus every nested authorised call. */
function contextCount(inv: xdr.SorobanAuthorizedInvocation): number {
  const fn = inv.function;
  const self =
    fn.type === "sorobanAuthorizedFunctionTypeContractFn" ||
    fn.type === "sorobanAuthorizedFunctionTypeCreateContractHostFn" ||
    fn.type === "sorobanAuthorizedFunctionTypeCreateContractV2HostFn"
      ? 1
      : 0;
  return self + inv.subInvocations.reduce((n, s) => n + contextCount(s), 0);
}

/** sha256(AuthDigestPreimage { account, context_rule_ids, signature_payload }), the preimage-v1 digest. */
export function authDigest(account: string, signaturePayload: Buffer, ruleIds: number[]): Buffer {
  const preimage = xdr.ScVal.scvMap([
    entry("account", new Address(account).toScVal()),
    entry("context_rule_ids", xdr.ScVal.scvVec(ruleIds.map((id) => xdr.ScVal.scvU32(id)))),
    entry("signature_payload", xdr.ScVal.scvBytes(signaturePayload)),
  ]);
  return Buffer.from(hash(preimage.toXdr()));
}

/**
 * Sign every auth entry that belongs to `account` with `owner`'s key, using context rule 0
 * (the Default rule) for every context. Other entries pass through unchanged.
 */
export async function signForAccount(
  entries: xdr.SorobanAuthorizationEntry[],
  account: string,
  owner: Keypair,
  validLedgers = 60,
): Promise<xdr.SorobanAuthorizationEntry[]> {
  return signAt(entries, account, owner, (await server.getLatestLedger()).sequence + validLedgers);
}

/** Sign this account's entries with `owner` (rule 0 for every context), valid until `expiration`. */
export function signAt(entries: xdr.SorobanAuthorizationEntry[], account: string, owner: Keypair, expiration: number): xdr.SorobanAuthorizationEntry[] {
  return entries.map((e) => {
    if (e.credentials.type === "sorobanCredentialsSourceAccount") return e;
    const who = Address.fromScAddress(addressCredentials(e.credentials).address).toString();
    if (who !== account) return e;
    const ruleIds = new Array(contextCount(e.rootInvocation)).fill(0);
    const payload = Buffer.from(hash(buildAuthorizationEntryPreimage(e, expiration, PASSPHRASE).toXdr()));
    const sig = owner.sign(authDigest(account, payload, ruleIds));
    const authPayload = xdr.ScVal.scvMap([
      entry("context_rule_ids", xdr.ScVal.scvVec(ruleIds.map((id) => xdr.ScVal.scvU32(id)))),
      entry(
        "signers",
        xdr.ScVal.scvMap([new xdr.ScMapEntry({ key: externalSigner(owner.rawPublicKey()), val: xdr.ScVal.scvBytes(sig) })]),
      ),
    ]);
    return withSignature(e, expiration, authPayload);
  });
}
