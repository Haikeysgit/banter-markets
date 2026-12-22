// Withdrawals: a test USD transfer from the user's smart account to any Stellar address, signed on
// the user's device and paid for by the sponsor. Checked like bets: strict amount, balance, the
// shared daily limit, and one result per signature however many times it is resubmitted.
import { StrKey } from "@stellar/stellar-sdk";

import { HttpError } from "../accounts/service.js";
import { ContractCallError, SponsorRefused } from "../chain/errors.js";
import type { Db } from "../db/client.js";
import { users, withdrawals } from "../db/schema.js";
import { checkDailyLimit, refused, usd, type MarketsChain } from "../markets/service.js";
import { invocationHash, withdrawalLedger, type Settled } from "../markets/submissions.js";

type User = typeof users.$inferSelect;

const STROOPS = /^[1-9]\d{0,18}$/;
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
  const prepared = await transferChain(chain).prepare.call(chain, { from: user.accountAddress, to, amount }).catch((e) => {
    // The balance was checked above, so what's left is the receiving end: a G address must have
    // agreed to hold this token first.
    if (e instanceof ContractCallError) throw new HttpError(400, "That address can't receive test USD yet. Its owner has to add the TUSD token to it first.");
    throw e;
  });
  await db.insert(withdrawals).values({ userId: user.id, toAddress: to, amount, invocationHash: invocationHash(prepared.invocation), createdAt: now });
  return prepared;
}

const answer = (s: Settled) => ({ id: s.id, hash: s.hash, done: s.done });

/** Has it arrived? `done: false` means still checking. */
export async function withdrawResult(db: Db, user: User, id: string) {
  return answer(await withdrawalLedger.result(db, user.id, id));
}

export async function submitWithdraw(db: Db, chain: MarketsChain, user: User, body: { signedAuth: unknown; invocation: unknown }, now: Date, ip?: string) {
  const s = await withdrawalLedger.submit(db, user.id, body, {
    check: (tx, fresh, w) => checkDailyLimit(tx, fresh, w.amount, now),
    send: (_w, signedAuth, invocation, hooks) => transferChain(chain).submit.call(chain, signedAuth, invocation, { userId: user.id, account: user.accountAddress, ip }, hooks),
    explain: (_w, e) => {
      if (e instanceof HttpError) return e;
      if (e instanceof SponsorRefused) return refused(e);
      console.error("withdrawal failed", e);
      return new HttpError(502, "The network didn't take the withdrawal. Nothing was sent; try again.");
    },
  });
  return answer(s);
}
