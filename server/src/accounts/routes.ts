import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";

import type { Db } from "../db/client.js";
import { HttpError, grantFaucet, lowerLimits, registerUser, userForToken, type Chain } from "./service.js";

export const SESSION_COOKIE = "banter_session";

export function accountRoutes(app: FastifyInstance, deps: { db: Db; chain: Chain; now: () => Date; secureCookies: boolean }) {
  const { db, chain, now } = deps;

  async function requireUser(req: FastifyRequest) {
    const user = await userForToken(db, req.cookies[SESSION_COOKIE], now());
    if (!user) throw new HttpError(401, "Sign in first.");
    return user;
  }

  app.post("/api/accounts/register", async (req, reply: FastifyReply) => {
    const body = z
      .object({ handle: z.string(), accountAddress: z.string(), signerKind: z.enum(["passkey", "demo"]) })
      .safeParse(req.body);
    if (!body.success) throw new HttpError(400, "Handle, account address and signer kind are required.");
    const { user, token } = await registerUser(db, body.data, now());
    reply.setCookie(SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: "lax",
      secure: deps.secureCookies,
      path: "/",
      maxAge: 30 * 24 * 60 * 60,
    });
    // Sign-up includes the first $1,000 of test dollars (spec, Accounts). A faucet hiccup does
    // not undo the sign-up; the user can claim from Add money.
    let faucet: { hash?: string; error?: string } = {};
    try {
      faucet = await grantFaucet(db, chain, user.id, now());
    } catch (e) {
      faucet = { error: e instanceof Error ? e.message : "faucet unavailable" };
    }
    reply.code(201);
    return { user: publicUser(user), faucet };
  });

  app.post("/api/faucet", async (req) => grantFaucet(db, chain, (await requireUser(req)).id, now()));

  app.patch("/api/me/limits", async (req) => {
    const body = z.object({ perBet: z.string().optional(), daily: z.string().optional() }).safeParse(req.body);
    if (!body.success) throw new HttpError(400, "Limits are whole amounts above zero.");
    return lowerLimits(db, (await requireUser(req)).id, body.data);
  });

  app.get("/api/me", async (req) => ({ user: publicUser(await requireUser(req)) }));
}

function publicUser(u: { id: string; handle: string; accountAddress: string; signerKind: string; isDemo: boolean; perBetLimit: bigint; dailyLimit: bigint }) {
  return {
    id: u.id,
    handle: u.handle,
    accountAddress: u.accountAddress,
    signerKind: u.signerKind,
    isDemo: u.isDemo,
    perBetLimit: u.perBetLimit.toString(),
    dailyLimit: u.dailyLimit.toString(),
  };
}
