// Passkeys: the user's wallet signer lives in the phone's secure hardware (Face ID, fingerprint),
// checked on-chain by OpenZeppelin's WebAuthn verifier. Formats follow stellar/smart-account-kit
// 0.11.1 (Apache-2.0): key data = 65-byte P-256 key || credential id; signature = XDR of
// ScMap{authenticator_data, client_data, signature} with a 64-byte low-S signature.
import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { xdr } from "@stellar/stellar-sdk";

import { WEBAUTHN_VERIFIER, externalKey, type WalletSigner } from "./sign";

const N = BigInt("0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551");
const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const fromHex = (h: string) => Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));
const b64urlDecode = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=")), (c) => c.charCodeAt(0));
const b64urlEncode = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** DER ECDSA signature to the 64-byte r||s form, with s flipped to the low half (Stellar requires it). */
export function compactSignature(sig: Uint8Array): Uint8Array {
  const fail = (why: string) => new Error(`Bad passkey signature: ${why}`);
  if (sig.length < 8 || sig[0] !== 0x30 || sig[1] !== sig.length - 2) throw fail("not a DER sequence");
  if (sig[2] !== 0x02) throw fail("missing r");
  const rLen = sig[3];
  const r = sig.subarray(4, 4 + rLen);
  if (sig[4 + rLen] !== 0x02) throw fail("missing s");
  const sLen = sig[5 + rLen];
  const s = sig.subarray(6 + rLen, 6 + rLen + sLen);
  if (6 + rLen + sLen !== sig.length || rLen < 1 || rLen > 33 || sLen < 1 || sLen > 33) throw fail("bad lengths");
  const rv = BigInt("0x" + toHex(r));
  let sv = BigInt("0x" + toHex(s));
  if (rv < 1n || rv >= N || sv < 1n || sv >= N) throw fail("out of range");
  if (sv > N / 2n) sv = N - sv;
  return fromHex(rv.toString(16).padStart(64, "0") + sv.toString(16).padStart(64, "0"));
}

/** The 65-byte uncompressed P-256 point at the end of a SubjectPublicKeyInfo. */
export function rawFromSpki(spki: Uint8Array): Uint8Array {
  const raw = spki.subarray(spki.length - 65);
  if (raw.length !== 65 || raw[0] !== 0x04) throw new Error("This passkey isn't a P-256 key.");
  return Uint8Array.from(raw);
}

export const passkeyKeyData = (publicKey: Uint8Array, credentialId: string) => {
  const cred = b64urlDecode(credentialId);
  const out = new Uint8Array(publicKey.length + cred.length);
  out.set(publicKey);
  out.set(cred, publicKey.length);
  return out;
};

export function webAuthnSignatureBytes(p: { authenticatorData: Uint8Array; clientDataJSON: Uint8Array; signature: Uint8Array }): Uint8Array {
  const e = (k: string, v: Uint8Array) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(k), val: xdr.ScVal.scvBytes(Buffer.from(v)) });
  return xdr.ScVal.scvMap([e("authenticator_data", p.authenticatorData), e("client_data", p.clientDataJSON), e("signature", p.signature)]).toXDR();
}

export type StoredPasskey = { credentialId: string; publicKey: string };

/** Create a passkey for a new account. The device shows its own prompt. */
export async function createPasskey(handle: string): Promise<StoredPasskey> {
  const challenge = b64urlEncode(crypto.getRandomValues(new Uint8Array(32)));
  const reg = await startRegistration({
    optionsJSON: {
      challenge,
      rp: { id: location.hostname, name: "Banter Markets" },
      user: { id: b64urlEncode(crypto.getRandomValues(new Uint8Array(16))), name: handle, displayName: handle },
      pubKeyCredParams: [{ alg: -7, type: "public-key" }],
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
      timeout: 120_000,
    },
  });
  const spki = reg.response.publicKey;
  if (!spki) throw new Error("This device didn't share its passkey. Try another browser, or the demo wallet.");
  return { credentialId: reg.id, publicKey: toHex(rawFromSpki(b64urlDecode(spki))) };
}

/** Ask the device to sign a challenge. Without a credential id any saved passkey for this site can answer. */
export async function assert(challenge: string, credentialId?: string) {
  const a = await startAuthentication({
    optionsJSON: {
      challenge,
      rpId: location.hostname,
      userVerification: "required",
      timeout: 120_000,
      ...(credentialId ? { allowCredentials: [{ id: credentialId, type: "public-key" as const }] } : {}),
    },
  });
  return { credentialId: a.id, authenticatorData: a.response.authenticatorData, clientDataJSON: a.response.clientDataJSON, signature: a.response.signature };
}

/** The wallet signer for a passkey: the digest is the WebAuthn challenge. */
export function passkeySigner(pk: StoredPasskey): WalletSigner {
  return {
    kind: "passkey",
    key: externalKey(WEBAUTHN_VERIFIER, passkeyKeyData(fromHex(pk.publicKey), pk.credentialId)),
    async sign(digest) {
      const a = await assert(b64urlEncode(digest), pk.credentialId);
      return webAuthnSignatureBytes({
        authenticatorData: b64urlDecode(a.authenticatorData),
        clientDataJSON: b64urlDecode(a.clientDataJSON),
        signature: compactSignature(b64urlDecode(a.signature)),
      });
    },
  };
}

export const passkeysSupported = () => typeof window !== "undefined" && !!window.PublicKeyCredential;
