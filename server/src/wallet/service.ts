// Withdrawals: a test USD transfer from the user's smart account to any Stellar address, signed on
// the user's device and paid for by the sponsor. Checked like bets: strict amount, balance, the
// shared daily limit, and one result per signature however many times it is resubmitted.
import { StrKey } from "@stellar/stellar-sdk";
import { and, desc, eq } from "drizzle-orm";
import { createHash } from "node:crypto";

import { HttpError } from "../accounts/service.js";
import type { Db } from "../db/client.js";
import { users, withdrawals } from "../db/schema.js";
import { checkDailyLimit, type MarketsChain } from "../markets/service.js";
import { usd } from "../markets/service.js";

type User = typeof users.$inferSelect;

const STROOPS = /^[1-9]\d{0,18}$/;
const invHash = (inv: string) => createHash("sha256").update(inv).digest("hex");
const isStellarAddress = (a: string) => StrKey.isValidEd25519PublicKey(a) || StrKey.isValidContract(a);

function transferChain(chain: MarketsChain) {
  if (!chain.prepareTransfer || !chain.submitTransfer) throw new HttpError(503, "Withdrawals aren't available right now.");
  return { prepare: chain.prepareTransfer, submit: chain.submitTransfer };
}

export async function prepareWithdraw(db: Db, chain: MarketsChain, user: User, body: { to: unknown; amount: unknown }, now: Date) {
  const to = typeof body.to === "string" ? body.to.trim() : "";
  if (!isStellarAddress(to)) throw new HttpError(400, "That doesn't look like a Stellar address. It starts with G or C and has 56 characters.");
  if (to === user.accountAddress) throw new HttpError(400, "That's your own Banter address.");
  if (typeof body.amount !== "string" || !STROOPS.test(body.amount)) throw new HttpError(400, "Enter an amount in dollars and cents.");
  const amount = BigInt(body.amount);
  await checkDailyLimit(db, user, amount, now);
  const balance = await chain.balanceOf(user.accountAddress);
  if (amount > balance) throw new HttpError(400, `You have ${usd(balance)}. Withdraw that or less.`);
  const prepared = await transferChain(chain).prepare.call(chain, { from: user.accountAddress, to, amount });
  await db.insert(withdrawals).values({ userId: user.id, toAddress: to, amount, invocationHash: invHash(prepared.invocation), createdAt: now });
  return prepared;
}

async function waitForResult(db: Db, authKey: string) {
  for (let i = 0; i < 1400; i++) {
    const [w] = await db.select().from(withdrawals).where(eq(withdrawals.authKey, authKey));
    if (!w) break;
    if (w.status === "done") return { hash: w.txHash! };
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new HttpError(409, "That withdrawal didn't go through. Try again.");
}

export async function submitWithdraw(db: Db, chain: MarketsChain, user: User, body: { signedAuth: unknown; invocation: unknown }, now: Date, ip?: string) {
  const { signedAuth, invocation } = body;
  if (!Array.isArray(signedAuth) || !signedAuth.length || !signedAuth.every((a) => typeof a === "string") || typeof invocation !== "string") {
    throw new HttpError(400, "Signed withdrawal is missing.");
  }
  const authKey = createHash("sha256").update(JSON.stringify(signedAuth)).update(invocation).digest("hex");
  const [existing] = await db.select().from(withdrawals).where(eq(withdrawals.authKey, authKey));
  if (existing) return waitForResult(db, authKey);

  const [prepared] = await db
    .select()
    .from(withdrawals)
    .where(and(eq(withdrawals.userId, user.id), eq(withdrawals.invocationHash, invHash(invocation)), eq(withdrawals.status, "prepared")))
    .orderBy(desc(withdrawals.createdAt))
    .limit(1);
  if (!prepared) throw new HttpError(400, "Prepare the withdrawal first.");
  await checkDailyLimit(db, user, prepared.amount, now);

  let claimed: { id: string }[];
  try {
    claimed = await db
      .update(withdrawals)
      .set({ status: "submitting", authKey })
      .where(and(eq(withdrawals.id, prepared.id), eq(withdrawals.status, "prepared")))
      .returning({ id: withdrawals.id });
  } catch {
    claimed = [];
  }
  if (!claimed.length) return waitForResult(db, authKey);

  try {
    const res = await transferChain(chain).submit.call(chain, signedAuth as string[], invocation, { userId: user.id, ip });
    await db.update(withdrawals).set({ status: "done", txHash: res.hash }).where(eq(withdrawals.id, prepared.id));
    return { hash: res.hash };
  } catch (e) {
    await db.update(withdrawals).set({ status: "prepared", authKey: null }).where(eq(withdrawals.id, prepared.id));
    if (e instanceof HttpError) throw e;
    throw new HttpError(502, "The network didn't take the withdrawal. Nothing was sent; try again.");
  }
}
