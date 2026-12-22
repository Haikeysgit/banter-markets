// The user's wallet on this device: sign up, sign back in, and sign bets.
// - Passkey wallets live in the device's secure hardware; any device with the passkey can sign in.
// - Demo wallets keep an Ed25519 key in this browser (labeled "demo wallet"); it never leaves it.
import { Keypair } from "@stellar/stellar-sdk";

import { api, type Me, type Prepared, type User } from "./api";
import { assert, createPasskey, passkeySigner, passkeysSupported } from "./passkey";
import { checkBetEntries, demoSigner, signEntries, type BetIntent, type WalletSigner } from "./sign";

const KEY = "banter.wallet";
type Stored = { kind: "passkey"; credentialId: string; publicKey: string } | { kind: "demo"; secret: string };

const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const b64urlToBytes = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=")), (c) => c.charCodeAt(0));

function stored(): Stored | null {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "null");
  } catch {
    return null;
  }
}
const store = (s: Stored) => localStorage.setItem(KEY, JSON.stringify(s));

export const canUsePasskey = passkeysSupported;
export const hasDemoKeyHere = () => stored()?.kind === "demo";

/** Create the wallet (the server deploys it, sponsor pays) and the account, with the first $1,000. */
export async function signUp(handle: string, kind: "passkey" | "demo") {
  if (kind === "passkey") {
    const pk = await createPasskey(handle);
    const res = await api<{ user: User; faucet: { hash?: string; error?: string } }>("/accounts/register", { body: { handle, signer: { kind, ...pk } } });
    store({ kind: "passkey", ...pk });
    return res;
  }
  const kp = Keypair.random();
  const res = await api<{ user: User; faucet: { hash?: string; error?: string } }>("/accounts/register", {
    body: { handle, signer: { kind, publicKey: toHex(kp.rawPublicKey()) } },
  });
  store({ kind: "demo", secret: kp.secret() });
  return res;
}

/** Sign back in by signing a one-time challenge with the passkey or this browser's demo key. */
export async function signIn(): Promise<User> {
  const { challenge } = await api<{ challenge: string }>("/accounts/challenge", { body: {} });
  const s = stored();
  if (s?.kind === "demo") {
    const kp = Keypair.fromSecret(s.secret);
    const signature = toHex(kp.sign(Buffer.from(b64urlToBytes(challenge))));
    return (await api<{ user: User }>("/accounts/login", { body: { kind: "demo", publicKey: toHex(kp.rawPublicKey()), challenge, signature } })).user;
  }
  // Any passkey saved for this site can answer; the server knows whose it is.
  const a = await assert(challenge, s?.kind === "passkey" ? s.credentialId : undefined);
  const { user } = await api<{ user: User & { signerPublicKey: string | null; credentialId: string | null } }>("/accounts/login", {
    body: { kind: "passkey", challenge, credentialId: a.credentialId, authenticatorData: a.authenticatorData, clientDataJSON: a.clientDataJSON, signature: a.signature },
  });
  if (user.signerPublicKey && user.credentialId) store({ kind: "passkey", credentialId: user.credentialId, publicKey: user.signerPublicKey });
  return user;
}

export const logOut = () => api<void>("/accounts/logout", { body: {} });

/** The signer for the signed-in user on this device. */
export function signerFor(user: Me["user"] & { signerPublicKey?: string | null; credentialId?: string | null }): WalletSigner {
  if (user.signerKind === "passkey") {
    if (!user.signerPublicKey || !user.credentialId) throw new Error("This account's passkey details are missing. Sign in again.");
    return passkeySigner({ credentialId: user.credentialId, publicKey: user.signerPublicKey });
  }
  const s = stored();
  if (s?.kind !== "demo") throw new Error("This demo wallet's key is on another browser. Sign in there to take a side.");
  return demoSigner(Keypair.fromSecret(s.secret));
}

/** Check the prepared bet is exactly the one on screen, then sign it on the device. */
export async function signBet(prepared: Prepared, intent: BetIntent, signer: WalletSigner): Promise<string[]> {
  const entries = checkBetEntries(prepared.authEntries, intent);
  return signEntries(entries, intent.account, signer, prepared.expirationLedger);
}

/** "Try the demo": a demo wallet with a guest handle, straight into the seeded demo circle. */
export async function tryDemo(): Promise<string> {
  const handle = `guest_${Math.random().toString(36).slice(2, 8)}`;
  await signUp(handle, "demo");
  return (await api<{ circleId: string }>("/demo/start", { body: {} })).circleId;
}
