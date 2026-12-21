// @vitest-environment node
import { scValToNative, xdr } from "@stellar/stellar-sdk";
import { createHash, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import { describe, expect, it } from "vitest";

import { compactSignature, passkeyKeyData, rawFromSpki, webAuthnSignatureBytes } from "./passkey";

const N = BigInt("0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551");
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const big = (b: Uint8Array) => BigInt("0x" + hex(b));

/** DER-encode r and s as an ECDSA signature. */
function der(r: bigint, s: bigint): Uint8Array {
  const int = (v: bigint) => {
    let b = Buffer.from(v.toString(16).padStart(64, "0"), "hex");
    while (b.length > 1 && b[0] === 0 && !(b[1] & 0x80)) b = b.subarray(1);
    if (b[0] & 0x80) b = Buffer.concat([Buffer.from([0]), b]);
    return Buffer.concat([Buffer.from([2, b.length]), b]);
  };
  const body = Buffer.concat([int(r), int(s)]);
  return Buffer.concat([Buffer.from([0x30, body.length]), body]);
}

describe("passkey signatures", () => {
  it("compact_signature_is_64_bytes_low_s_and_still_valid", () => {
    const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const msg = Buffer.from("bet");
    for (let i = 0; i < 20; i++) {
      const sigDer = sign("sha256", msg, { key: privateKey, dsaEncoding: "der" });
      const c = compactSignature(sigDer);
      expect(c).toHaveLength(64);
      expect(big(c.subarray(32)) <= N / 2n).toBe(true); // Stellar only accepts low-S
      expect(verify("sha256", msg, { key: publicKey, dsaEncoding: "ieee-p1363" }, c)).toBe(true);
    }
  });

  it("high_s_is_flipped_to_low_s", () => {
    const r = 0x1234n;
    const high = N - 5n;
    const c = compactSignature(der(r, high));
    expect(big(c.subarray(0, 32))).toBe(r);
    expect(big(c.subarray(32))).toBe(5n);
  });

  it("malformed_der_is_rejected", () => {
    expect(() => compactSignature(new Uint8Array([0x31, 2, 0, 0]))).toThrow();
    expect(() => compactSignature(new Uint8Array(70))).toThrow();
  });

  it("public_key_comes_out_of_the_spki", () => {
    const { publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const spki = publicKey.export({ format: "der", type: "spki" });
    const raw = rawFromSpki(spki);
    expect(raw).toHaveLength(65);
    expect(raw[0]).toBe(4);
    const jwk = createPublicKey({ key: spki, format: "der", type: "spki" }).export({ format: "jwk" });
    expect(hex(raw.subarray(1, 33))).toBe(Buffer.from(jwk.x!, "base64url").toString("hex"));
  });

  it("key_data_and_signature_use_the_verifier_layout", () => {
    // smart-account-kit layout: key data = 65-byte key || credential id bytes; the signature is the
    // XDR of ScMap{authenticator_data, client_data, signature}.
    const pub = new Uint8Array(65).fill(4);
    const cred = Buffer.from("credential").toString("base64url");
    expect(hex(passkeyKeyData(pub, cred))).toBe(hex(pub) + Buffer.from("credential").toString("hex"));
    const bytes = webAuthnSignatureBytes({ authenticatorData: new Uint8Array([1, 2]), clientDataJSON: new Uint8Array([3]), signature: new Uint8Array(64).fill(9) });
    const m = scValToNative(xdr.ScVal.fromXDR(Buffer.from(bytes)));
    expect(Object.keys(m)).toEqual(["authenticator_data", "client_data", "signature"]);
    expect(hex(m.signature)).toBe("09".repeat(64));
    expect(createHash("sha256").update(bytes).digest()).toHaveLength(32);
  });
});
