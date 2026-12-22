import type { Provisioner } from "./provision.js";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";

import type { Db } from "../db/client.js";
import { eq } from "drizzle-orm";

import { users } from "../db/schema.js";
import { leftToday } from "../markets/service.js";
import type { Hub } from "../stream/hub.js";
import { HttpError, assertCanRegister, faucetNextAt, endSession, grantFaucet, lowerLimits, newSession, registerUser, userForToken, type Chain } from "./service.js";
import { ChallengeStore, SignerSchema, verifyDemo, verifyPasskey } from "./signers.js";

export const SESSION_COOKIE = "banter_session";

/** The signed-in user, or undefined. */
export function sessionUser(db: Db, req: FastifyRequest, now: Date) {
  return userForToken(db, req.cookies[SESSION_COOKIE], now);
}

export async function requireUser(db: Db, req: FastifyRequest, now: Date) {
  const user = await sessionUser(db, req, now);
  if (!user) throw new HttpError(401, "Sign in first.");
  return user;
}

export function accountRoutes(
  app: FastifyInstance,
  deps: {
    db: Db;
    hub: Hub;
    wallets: Provisioner; chain: Chain; now: () => Date; secureCookies: boolean; site: { origin: string; rpId: string }; challenges: ChallengeStore },
) {
  const { db, chain, now } = deps;
  const setSession = (reply: FastifyReply, token: string) =>
    reply.setCookie(SESSION_COOKIE, token, { httpOnly: true, sameSite: "lax", secure: deps.secureCookies, path: "/", maxAge: 30 * 24 * 60 * 60 });

  /** Sign up: deploy a wallet controlled by the user's passkey (or demo key), then register. */
  app.post("/api/accounts/register", async (req, reply: FastifyReply) => {
    const body = z.object({ handle: z.string(), signer: SignerSchema }).safeParse(req.body);
    if (!body.success) throw new HttpError(400, "A handle and a valid passkey or demo key are required.");
    const { handle, signer } = body.data;
    // Check what we can before paying for a wallet.
    await assertCanRegister(db, handle, signer.publicKey);
    const planned = chain.planWallet?.(signer, { ip: req.ip });
    const accountAddress = planned ?? (await chain.createWallet(signer, { ip: req.ip }));
    const { user, token } = await registerUser(
      db,
      { handle, accountAddress, signerKind: signer.kind, signerPublicKey: signer.publicKey, credentialId: signer.kind === "passkey" ? signer.credentialId : undefined, walletPending: !!planned },
      now(),
    );
    setSession(reply, token);
    // Sign-up includes the first $1,000 of test dollars (spec, Accounts). A faucet hiccup does
    // not undo the sign-up; the user can claim from Add money.
    let faucet: { hash?: string; error?: string } = {};
    if (planned) void deps.wallets.start(user).catch(() => {});
    else {
      try {
        faucet = await grantFaucet(db, chain, user.id, now());
      } catch (e) {
        faucet = { error: e instanceof Error ? e.message : "faucet unavailable" };
      }
    }
    reply.code(201);
    return { user: publicUser(user), faucet };
  });

  /** A one-time challenge to sign with the passkey or demo key. */
  app.post("/api/accounts/challenge", async () => ({ challenge: deps.challenges.issue() }));

  /** Sign back in by signing the challenge. Wrong, reused or expired proofs get 401. */
  app.post("/api/accounts/login", async (req, reply: FastifyReply) => {
    const body = z
      .discriminatedUnion("kind", [
        z.object({ kind: z.literal("passkey"), credentialId: z.string(), challenge: z.string(), authenticatorData: z.string(), clientDataJSON: z.string(), signature: z.string() }),
        z.object({ kind: z.literal("demo"), publicKey: z.string(), challenge: z.string(), signature: z.string() }),
      ])
      .safeParse(req.body);
    const denied = new HttpError(401, "That sign-in didn't check out. Try again.");
    if (!body.success) throw denied;
    const b = body.data;
    if (!deps.challenges.consume(b.challenge)) throw denied;
    const [user] = await db
      .select()
      .from(users)
      .where(b.kind === "passkey" ? eq(users.credentialId, b.credentialId) : eq(users.signerPublicKey, b.publicKey));
    if (!user?.signerPublicKey) throw denied;
    const ok = b.kind === "passkey" ? verifyPasskey(user.signerPublicKey, b.challenge, b, deps.site) : verifyDemo(user.signerPublicKey, b.challenge, b.signature);
    if (!ok) throw denied;
    setSession(reply, await newSession(db, user.id, now()));
    return { user: publicUser(user) };
  });

  /** Log out: this device's session ends. The wallet and its money stay on-chain. */
  app.post("/api/accounts/logout", async (req, reply: FastifyReply) => {
    const u = await sessionUser(db, req, now());
    await endSession(db, req.cookies[SESSION_COOKIE]);
    if (u) deps.hub.disconnect(u.id);
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
    return reply.code(204).send();
  });

  app.post("/api/faucet", async (req) => {
    const u = await requireUser(db, req, now());
    await deps.wallets.ready(u);
    return grantFaucet(db, chain, u.id, now());
  });

  app.patch("/api/me/limits", async (req) => {
    const body = z.object({ perBet: z.string().optional(), daily: z.string().optional() }).safeParse(req.body);
    if (!body.success) throw new HttpError(400, "Limits are whole amounts above zero.");
    return lowerLimits(db, (await requireUser(db, req, now())).id, body.data);
  });

  app.get("/api/me", async (req) => {
    const u = await requireUser(db, req, now());
    const [left, next] = await Promise.all([leftToday(db, u, now()), faucetNextAt(db, u.id, now())]);
    return { user: publicUser(u), leftToday: left.toString(), faucetNextAt: next };
  });
}

function publicUser(u: {
  id: string;
  handle: string;
  accountAddress: string;
  signerKind: string;
  isDemo: boolean;
  perBetLimit: bigint;
  dailyLimit: bigint;
  signerPublicKey: string | null;
  credentialId: string | null;
}) {
  return {
    id: u.id,
    // Public parts of the wallet's signer, so any device can rebuild it for signing.
    signerPublicKey: u.signerPublicKey,
    credentialId: u.credentialId,
    handle: u.handle,
    accountAddress: u.accountAddress,
    signerKind: u.signerKind,
    isDemo: u.isDemo,
    perBetLimit: u.perBetLimit.toString(),
    dailyLimit: u.dailyLimit.toString(),
  };
}
