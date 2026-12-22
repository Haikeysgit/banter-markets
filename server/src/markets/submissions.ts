// A signed bet or withdrawal, from the user's tap to its final word. Three promises:
//   - one signature moves money once, however often it is sent to us;
//   - the daily limit holds when requests arrive together;
//   - "nothing was charged" is only said when it's certain. Until then the money counts as spent
//     and the answer is "still checking", settled later from the chain, even after a restart.
import { and, desc, eq } from "drizzle-orm";
import { createHash } from "node:crypto";

import { HttpError } from "../accounts/service.js";
import { OutcomeUnknownError } from "../chain/errors.js";
import type { SendHooks } from "../chain/lanes.js";
import type { Db } from "../db/client.js";
import { betSubmissions, users, withdrawals } from "../db/schema.js";

/** What the chain says about a transaction we sent. `from`: how far back it can remember. */
export type TxOutcome = { status: "success"; shares?: bigint } | { status: "failed" } | { status: "missing"; ledgerTime: Date; from?: Date };

export type Settled = { id: string; hash: string | null; shares: bigint | null; done: boolean };

type Table = typeof betSubmissions;
type Row = Table["$inferSelect"];
type User = typeof users.$inferSelect;
type Words = { missing: string; prepareFirst: string; unknown: string; failed: string };

/** Signatures last 60 ledgers, about 5 minutes. Past this, one that hasn't landed never will. */
const SIGNATURE_LIFE_MS = 10 * 60_000;
/** How long one request waits for the answer before saying "still checking" (proxies cut at 60 s). */
const PATIENCE_MS = 20_000;
/** The same when nobody here is waiting on the network for it: only a lookup can settle it. */
const ORPHAN_MS = 1_000;

const sha = (...parts: string[]) => parts.reduce((h, p) => h.update(p), createHash("sha256")).digest("hex");
export const invocationHash = (invocation: string) => sha(invocation);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class Submissions {
  private table: Table;
  /** Sent from this process and not settled yet. */
  private landing = new Map<string, Promise<Settled>>();

  constructor(
    table: typeof betSubmissions | typeof withdrawals,
    private words: Words,
  ) {
    this.table = table as Table; // both have every column used here, except shares (bets only)
  }

  /**
   * Send a signed call once and wait for the result, or for the network to accept it.
   * `check` runs with the user's row locked, so two requests can't both fit under one limit.
   */
  async submit(
    db: Db,
    userId: string,
    body: { signedAuth: unknown; invocation: unknown },
    o: {
      check: (db: Db, user: User, row: Row) => Promise<void>;
      send: (row: Row, signedAuth: string[], invocation: string, hooks: SendHooks) => Promise<{ hash: string; shares?: bigint }>;
      explain: (row: Row, e: unknown) => Promise<HttpError> | HttpError;
    },
  ): Promise<Settled> {
    const { signedAuth, invocation } = body;
    if (!Array.isArray(signedAuth) || !signedAuth.length || signedAuth.length > 8 || !signedAuth.every((a) => typeof a === "string") || typeof invocation !== "string") {
      throw new HttpError(400, this.words.missing);
    }
    const authKey = sha(JSON.stringify(signedAuth), invocation);
    const { row, fresh } = await db.transaction(async (t) => {
      const tx = t as unknown as Db;
      const [user] = await tx.select().from(users).where(eq(users.id, userId)).for("update");
      const [same] = await tx.select().from(this.table).where(and(eq(this.table.authKey, authKey), eq(this.table.userId, userId)));
      if (same) return { row: same, fresh: false };
      const [prepared] = await tx
        .select()
        .from(this.table)
        .where(and(eq(this.table.userId, userId), eq(this.table.invocationHash, invocationHash(invocation)), eq(this.table.status, "prepared")))
        .orderBy(desc(this.table.createdAt))
        .limit(1);
      if (!user || !prepared) throw new HttpError(400, this.words.prepareFirst);
      await o.check(tx, user, prepared);
      const [claimed] = await tx.update(this.table).set({ status: "submitting", authKey, txHash: null }).where(eq(this.table.id, prepared.id)).returning();
      return { row: claimed, fresh: true };
    });
    if (!fresh) return this.result(db, userId, row.id);

    let accepted!: (s: Settled) => void;
    const sent = new Promise<Settled>((r) => (accepted = r));
    const hooks: SendHooks = {
      // Saved before it is sent: whatever happens next, the chain can be asked about it.
      beforeSend: async (hash) => void (await db.update(this.table).set({ txHash: hash }).where(eq(this.table.id, row.id))),
      onSent: (hash) => accepted({ id: row.id, hash, shares: null, done: false }),
    };
    const done = this.land(db, row, () => o.send(row, signedAuth as string[], invocation, hooks), o.explain).finally(() => this.landing.delete(row.id));
    this.landing.set(row.id, done);
    done.catch(() => {}); // reported by whoever is waiting
    return Promise.race([done, sent, this.stillChecking(db, row.id)]);
  }

  private async land(db: Db, row: Row, send: () => Promise<{ hash: string; shares?: bigint }>, explain: (row: Row, e: unknown) => Promise<HttpError> | HttpError): Promise<Settled> {
    let res: { hash: string; shares?: bigint };
    try {
      res = await send();
    } catch (e) {
      if (e instanceof OutcomeUnknownError) {
        console.error(this.words.unknown, e.message);
        return { id: row.id, hash: e.hash, shares: null, done: false };
      }
      await this.release(db, row.id);
      throw await explain(row, e);
    }
    // It's on the chain. If saving that fails, reconcile() reads it back from there.
    await this.finish(db, row.id, res.hash, res.shares).catch((e) => console.error("couldn't save a confirmed transaction; will read it back", e));
    return { id: row.id, hash: res.hash, shares: res.shares ?? null, done: true };
  }

  private async finish(db: Db, id: string, hash: string, shares?: bigint) {
    await db.update(this.table).set({ status: "done", txHash: hash, ...(shares === undefined ? {} : { shares }) }).where(eq(this.table.id, id));
  }

  /** Certain it never happened: it stops counting toward the limit, and can be tried again. */
  private async release(db: Db, id: string) {
    await db.update(this.table).set({ status: "prepared", authKey: null, txHash: null }).where(eq(this.table.id, id));
  }

  private async read(db: Db, id: string) {
    const [s] = await db.select().from(this.table).where(eq(this.table.id, id));
    return s;
  }

  private async stillChecking(db: Db, id: string): Promise<Settled> {
    await new Promise((r) => setTimeout(r, PATIENCE_MS).unref());
    return { id, hash: (await this.read(db, id))?.txHash ?? null, shares: null, done: false };
  }

  /** The final word on one of the user's submissions, or `done: false` while it's being checked. */
  async result(db: Db, userId: string, id: string): Promise<Settled> {
    const s = /^[0-9a-f-]{36}$/i.test(id) ? await this.read(db, id) : undefined;
    if (!s || s.userId !== userId) throw new HttpError(404, "No such transaction.");
    for (const until = Date.now() + ORPHAN_MS; ; await sleep(100)) {
      const going = this.landing.get(id);
      if (going) return Promise.race([going, this.stillChecking(db, id)]);
      const now = await this.read(db, id);
      if (now?.status === "done") return { id, hash: now.txHash, shares: now.shares ?? null, done: true };
      if (now?.status !== "submitting") throw new HttpError(409, this.words.failed);
      if (Date.now() >= until) return { id, hash: now.txHash, shares: null, done: false };
    }
  }

  /** Settle whatever was cut off (a restart, a silent network) by asking the chain. */
  async reconcile(db: Db, outcome: ((hash: string) => Promise<TxOutcome>) | undefined, now: Date) {
    for (const row of await db.select().from(this.table).where(eq(this.table.status, "submitting"))) {
      if (this.landing.has(row.id)) continue;
      try {
        // No hash means it was never sent; the wait covers another copy of the server still working on it.
        const out: TxOutcome | undefined = row.txHash ? await outcome?.(row.txHash) : { status: "missing", ledgerTime: now };
        if (out?.status === "success") await this.finish(db, row.id, row.txHash!, out.shares);
        else if (out?.status === "failed") await this.release(db, row.id);
        else if (out?.status === "missing") {
          const prepared = row.createdAt.getTime();
          const remembers = !out.from || out.from.getTime() <= prepared;
          if (remembers && out.ledgerTime.getTime() - prepared > SIGNATURE_LIFE_MS) await this.release(db, row.id);
        }
      } catch (e) {
        console.error(`couldn't check transaction ${row.txHash}; will try again`, e);
      }
    }
  }

  /** Wait for everything sent from here to settle (before shutting down). */
  async idle() {
    await Promise.allSettled([...this.landing.values()]);
  }
}

export const betLedger = new Submissions(betSubmissions, {
  missing: "The signature is missing.",
  prepareFirst: "Start again from the market.",
  unknown: "a bet has no answer from the network yet; it will be checked again",
  failed: "That didn't go through. Nothing was charged; try again.",
});

export const withdrawalLedger = new Submissions(withdrawals, {
  missing: "Signed withdrawal is missing.",
  prepareFirst: "Prepare the withdrawal first.",
  unknown: "a withdrawal has no answer from the network yet; it will be checked again",
  failed: "That withdrawal didn't go through. Nothing was sent; try again.",
});

export async function reconcile(db: Db, chain: { txOutcome?: (hash: string) => Promise<TxOutcome> }, now: Date) {
  for (const l of [betLedger, withdrawalLedger]) await l.reconcile(db, chain.txOutcome?.bind(chain), now);
}
