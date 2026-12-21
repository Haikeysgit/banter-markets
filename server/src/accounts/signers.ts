// Who controls a wallet, and how they prove it when signing in.
// - passkey: a P-256 key in the phone's secure hardware (Face ID, fingerprint), checked through
//   the WebAuthn verifier contract on-chain and here with the same signature rules.
// - demo: an Ed25519 key kept in the browser, for devices without passkeys (labeled "demo wallet").
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify } from "node:crypto";
import { z } from "zod";

const HEX = (bytes: number) => new RegExp(`^[0-9a-f]{${bytes * 2}}$`);

export const SignerSchema = z.discriminatedUnion("kind", [
  /** Uncompressed P-256 point (65 bytes, starts 04) and the WebAuthn credential id. */
  z.object({ kind: z.literal("passkey"), publicKey: z.string().regex(HEX(65)).startsWith("04"), credentialId: z.string().regex(/^[A-Za-z0-9_-]{16,1400}$/) }),
  /** Raw Ed25519 public key (32 bytes). */
  z.object({ kind: z.literal("demo"), publicKey: z.string().regex(HEX(32)) }),
]);
export type SignerInput = z.infer<typeof SignerSchema>;

export const CHALLENGE_TTL_MS = 5 * 60_000;

/** One-time sign-in challenges. Single server instance, so memory is enough. */
export class ChallengeStore {
  private open = new Map<string, number>();

  constructor(private now: () => Date) {}

  issue(): string {
    const c = randomBytes(32).toString("base64url");
    this.open.set(c, this.now().getTime() + CHALLENGE_TTL_MS);
    // Keep the map small: drop expired ones as new ones are issued.
    for (const [k, exp] of this.open) if (exp < this.now().getTime()) this.open.delete(k);
    return c;
  }

  /** True once per issued, unexpired challenge. */
  consume(c: string): boolean {
    const exp = this.open.get(c);
    this.open.delete(c);
    return exp !== undefined && exp >= this.now().getTime();
  }
}

export type PasskeyProof = { authenticatorData: string; clientDataJSON: string; signature: string };

const sha256 = (b: Buffer | string) => createHash("sha256").update(b).digest();

/**
 * Check a WebAuthn assertion the way the spec requires: the browser signed our challenge, for our
 * website and relying party, with the user verified (Face ID / fingerprint), using this key.
 */
export function verifyPasskey(publicKeyHex: string, challenge: string, proof: PasskeyProof, site: { origin: string; rpId: string }): boolean {
  try {
    const authData = Buffer.from(proof.authenticatorData, "base64url");
    const clientDataRaw = Buffer.from(proof.clientDataJSON, "base64url");
    const client = JSON.parse(clientDataRaw.toString("utf8"));
    if (client.type !== "webauthn.get" || client.challenge !== challenge || client.origin !== site.origin) return false;
    if (authData.length < 37 || !timingSafeEqual(authData.subarray(0, 32), sha256(site.rpId))) return false;
    const flags = authData[32];
    if (!(flags & 0x01) || !(flags & 0x04)) return false; // user present and verified
    const raw = Buffer.from(publicKeyHex, "hex");
    const key = createPublicKey({ key: { kty: "EC", crv: "P-256", x: raw.subarray(1, 33).toString("base64url"), y: raw.subarray(33, 65).toString("base64url") }, format: "jwk" });
    return verify("sha256", Buffer.concat([authData, sha256(clientDataRaw)]), { key, dsaEncoding: "der" }, Buffer.from(proof.signature, "base64url"));
  } catch {
    return false;
  }
}

/** Check an Ed25519 signature over the challenge bytes. */
export function verifyDemo(publicKeyHex: string, challenge: string, signatureHex: string): boolean {
  try {
    const kp = Keypair.fromPublicKey(StrKey.encodeEd25519PublicKey(Buffer.from(publicKeyHex, "hex")));
    return kp.verify(Buffer.from(challenge, "base64url"), Buffer.from(signatureHex, "hex"));
  } catch {
    return false;
  }
}
