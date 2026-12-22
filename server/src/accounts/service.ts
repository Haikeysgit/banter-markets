// Accounts, sessions, the daily test-dollar faucet and self-imposed limits.
import { StrKey } from "@stellar/stellar-sdk";
import { and, desc, eq, gt, isNotNull, or, sql } from "drizzle-orm";
import { createHash, randomBytes } from "node:crypto";

import type { Db } from "../db/client.js";
import { faucetGrants, sessions, users } from "../db/schema.js";
import type { SignerInput } from "./signers.js";

export const FAUCET_AMOUNT = 1_000n * 10_000_000n; // $1,000 test USD
const DAY_MS = 24 * 60 * 60 * 1000;
const SESSION_MS = 30 * DAY_MS;

export class HttpError extends Error {
  constructor(public status: number, message: string, public extra: Record<string, unknown> = {}) {
    super(message);
  }
}

export type Chain = {
  /**
   * The address this signer's wallet will have, before it's deployed. Throws when this caller has
   * made too many. With it, sign-up doesn't wait for the chain; without it, it does.
   */
  planWallet?(signer: SignerInput, caller?: { ip?: string }): string;
  mintTestUsd(to: string, amount: bigint): Promise<string>;
  /** Deploy a smart account controlled by this signer; the sponsor pays. Returns its C… address. */
  createWallet(signer: SignerInput, caller?: { ip?: string }): Promise<string>;
};

const HANDLE = /^[a-z0-9_]{3,20}$/;
/** Names people would take for us, or for the demo friends. */
const RESERVED = /^(banter.*|_*(admin|support|system|official|house|resolver|everyone)_*|.*_demo)$/;

function cleanHandle(raw: string): string {
  const handle = raw.trim().toLowerCase();
  if (!HANDLE.test(handle)) throw new HttpError(400, "Handles are 3 to 20 letters, numbers or underscores.");
  if (RESERVED.test(handle)) throw new HttpError(409, "That handle is taken.");
  return handle;
}
const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");

/** Refuse early, before a wallet is paid for: bad or taken handle, or a signer already in use. */
export async function assertCanRegister(db: Db, rawHandle: string, signerPublicKey: string) {
  const handle = cleanHandle(rawHandle);
  const taken = await db
    .select({ handle: users.handle })
    .from(users)
    .where(sql`${users.handle} = ${handle} or ${users.signerPublicKey} = ${signerPublicKey}`);
  if (taken.some((t) => t.handle === handle)) throw new HttpError(409, "That handle is taken.");
  if (taken.length) throw new HttpError(409, "That key already has an account. Sign in instead.");
}

export async function registerUser(
  db: Db,
  input: { handle: string; accountAddress: string; signerKind: "passkey" | "demo"; isDemo?: boolean; signerPublicKey?: string; credentialId?: string; walletPending?: boolean },
  now: Date,
) {
  const handle = cleanHandle(input.handle);
  if (!StrKey.isValidContract(input.accountAddress)) throw new HttpError(400, "That is not a Stellar smart-account address.");
  const taken = await db
    .select({ handle: users.handle, address: users.accountAddress })
    .from(users)
    .where(sql`${users.handle} = ${handle} or ${users.accountAddress} = ${input.accountAddress}`);
  if (taken.some((t) => t.handle === handle)) throw new HttpError(409, "That handle is taken.");
  if (taken.length) throw new HttpError(409, "That account is already registered.");
  const [user] = await db
    .insert(users)
    .values({
      handle,
      displayName: input.handle.trim(),
      accountAddress: input.accountAddress,
      signerKind: input.signerKind,
      isDemo: input.isDemo ?? false,
      signerPublicKey: input.signerPublicKey,
      credentialId: input.credentialId,
      walletPending: input.walletPending ?? false,
    })
    .returning();
  return { user, token: await newSession(db, user.id, now) };
}

/** A fresh 30-day session; returns the token for the cookie (only its hash is stored). */
export async function newSession(db: Db, userId: string, now: Date): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await db.insert(sessions).values({ tokenHash: hashToken(token), userId, expiresAt: new Date(now.getTime() + SESSION_MS) });
  return token;
}

export async function endSession(db: Db, token: string | undefined) {
  if (token) await db.delete(sessions).where(eq(sessions.tokenHash, hashToken(token)));
}

export async function userForToken(db: Db, token: string | undefined, now: Date) {
  if (!token) return undefined;
  const [row] = await db
    .select({ user: users })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.tokenHash, hashToken(token)), gt(sessions.expiresAt, now)));
  return row?.user;
}

/** The last top-up that counts. One with no transaction after this long was cut off: never sent. */
const CUT_OFF_MS = 2 * 60_000;
const countsAsGranted = (userId: string, now: Date) =>
  and(eq(faucetGrants.userId, userId), or(isNotNull(faucetGrants.txHash), gt(faucetGrants.grantedAt, new Date(now.getTime() - CUT_OFF_MS))));

/** When the next free top-up is allowed, or null if it is allowed now. */
export async function faucetNextAt(db: Db, userId: string, now: Date): Promise<string | null> {
  const [last] = await db.select().from(faucetGrants).where(countsAsGranted(userId, now)).orderBy(desc(faucetGrants.grantedAt)).limit(1);
  if (!last || now.getTime() - last.grantedAt.getTime() >= DAY_MS) return null;
  return new Date(last.grantedAt.getTime() + DAY_MS).toISOString();
}

/**
 * Grant $1,000 test USD if the user has had none in the last 24 hours. The grant row is written
 * under a lock on the user before minting, so two simultaneous taps cannot both be paid.
 */
export async function grantFaucet(db: Db, chain: Chain, userId: string, now: Date) {
  const grant = await db.transaction(async (tx) => {
    const [user] = await tx.select().from(users).where(eq(users.id, userId)).for("update");
    if (!user) throw new HttpError(404, "No such user.");
    const [last] = await tx.select().from(faucetGrants).where(countsAsGranted(userId, now)).orderBy(desc(faucetGrants.grantedAt)).limit(1);
    if (last && now.getTime() - last.grantedAt.getTime() < DAY_MS) {
      throw new HttpError(429, "You already got today's free test dollars.", {
        nextAt: new Date(last.grantedAt.getTime() + DAY_MS).toISOString(),
      });
    }
    const [row] = await tx.insert(faucetGrants).values({ userId, amount: FAUCET_AMOUNT, grantedAt: now }).returning();
    return { row, address: user.accountAddress };
  });
  try {
    const hash = await chain.mintTestUsd(grant.address, FAUCET_AMOUNT);
    await db.update(faucetGrants).set({ txHash: hash }).where(eq(faucetGrants.id, grant.row.id));
    return { hash };
  } catch (e) {
    // Nothing was paid: release today's grant so the user can try again.
    await db.delete(faucetGrants).where(eq(faucetGrants.id, grant.row.id));
    throw new HttpError(502, "The test-dollar faucet is busy. Try again in a minute.");
  }
}

const STROOPS = /^[1-9]\d{0,18}$/;

/** Users may lower their limits, never raise them (spec, Accounts). Values are stroop strings. */
export async function lowerLimits(db: Db, userId: string, input: { perBet?: string; daily?: string }) {
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  if (!user) throw new HttpError(404, "No such user.");
  const next = { perBet: user.perBetLimit, daily: user.dailyLimit };
  for (const key of ["perBet", "daily"] as const) {
    const v = input[key];
    if (v === undefined) continue;
    if (!STROOPS.test(v)) throw new HttpError(400, "Limits are whole amounts above zero.");
    const n = BigInt(v);
    if (n > next[key]) throw new HttpError(400, "Limits can only be lowered.");
    next[key] = n;
  }
  await db.update(users).set({ perBetLimit: next.perBet, dailyLimit: next.daily }).where(eq(users.id, userId));
  return { perBet: next.perBet.toString(), daily: next.daily.toString() };
}
