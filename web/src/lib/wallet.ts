// The user's wallet on this device: sign up, sign back in, and sign bets.
// - Passkey wallets live in the device's secure hardware; any device with the passkey can sign in.
// - Demo wallets keep an Ed25519 key in this browser (labeled "demo wallet"); it never leaves it.
// The two are kept apart, so trying the demo never replaces the passkey account, or the other way round.
import { Keypair } from "@stellar/stellar-sdk";

import { api, type Me, type Prepared, type User } from "./api";
import { assert, createPasskey, passkeySigner, passkeysSupported } from "./passkey";
import { checkBetEntries, demoSigner, signEntries, type BetIntent, type WalletSigner } from "./sign";

const PASSKEY = "banter.wallet";
const DEMO = "banter.demo";
type Passkey = { kind: "passkey"; credentialId: string; publicKey: string };
type Demo = { kind: "demo"; secret: string };

const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const b64urlToBytes = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=")), (c) => c.charCodeAt(0));

function read(key: string): Passkey | Demo | null {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null");
  } catch {
    return null;
  }
}
const store = (s: Passkey | Demo) => localStorage.setItem(s.kind === "demo" ? DEMO : PASSKEY, JSON.stringify(s));

function storedPasskey(): Passkey | null {
  const s = read(PASSKEY);
  return s?.kind === "passkey" ? s : null;
}
/** This browser's demo key. Older visits kept it in the passkey's place: move it out before that is reused. */
function storedDemo(): Demo | null {
  const old = read(PASSKEY);
  if (old?.kind === "demo") {
    store(old);
    localStorage.removeItem(PASSKEY);
  }
  const s = read(DEMO);
  return s?.kind === "demo" ? s : null;
}

export const canUsePasskey = passkeysSupported;
export const hasDemoKeyHere = () => storedDemo() !== null;

/** Create the wallet (the server deploys it, sponsor pays) and the account, with the first $1,000. */
export async function signUp(handle: string, kind: "passkey" | "demo") {
  storedDemo(); // moves an older demo key out of the way first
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

const newChallenge = async () => (await api<{ challenge: string }>("/accounts/challenge", { body: {} })).challenge;

/** Back to this browser's demo account, by signing a one-time challenge with its key. */
export async function signInDemo(): Promise<User> {
  const s = storedDemo();
  if (!s) throw new Error("There's no demo account in this browser.");
  const challenge = await newChallenge();
  const kp = Keypair.fromSecret(s.secret);
  const signature = toHex(kp.sign(Buffer.from(b64urlToBytes(challenge))));
  return (await api<{ user: User }>("/accounts/login", { body: { kind: "demo", publicKey: toHex(kp.rawPublicKey()), challenge, signature } })).user;
}

/** Log in: always the passkey account, never a demo one. */
export async function signIn(): Promise<User> {
  storedDemo(); // moves an older demo key out of the way first
  const challenge = await newChallenge();
  // Any passkey saved for this site can answer; the server knows whose it is.
  const a = await assert(challenge, storedPasskey()?.credentialId);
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
  const s = storedDemo();
  if (!s) throw new Error("This demo wallet's key is on another browser. Sign in there to take a side.");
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
