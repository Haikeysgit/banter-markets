// Sign-up answers at once; the wallet and the first $1,000 land behind it, and anything that needs
// them waits.
import { StrKey } from "@stellar/stellar-sdk";
import { eq } from "drizzle-orm";
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";

import { Provisioner } from "../src/accounts/provision.js";
import { registerUser, type Chain } from "../src/accounts/service.js";
import { createDb } from "../src/db/client.js";
import { users } from "../src/db/schema.js";

const NOW = new Date("2026-12-22T12:00:00Z");
let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

async function setup(over: Partial<Chain> = {}) {
  const made = await createDb({ memory: true });
  close = made.close;
  const calls = { wallets: 0, minted: 0 };
  const address = StrKey.encodeContract(createHash("sha256").update("k").digest());
  const chain: Chain = {
    planWallet: () => address,
    createWallet: async () => (calls.wallets++, address),
    mintTestUsd: async () => (calls.minted++, "tx"),
    ...over,
  };
  const { user } = await registerUser(made.db, { handle: "ada", accountAddress: address, signerKind: "demo", signerPublicKey: "k", walletPending: true }, NOW);
  const p = new Provisioner({ db: made.db, chain, now: () => NOW, log: () => {}, retryMs: 1 });
  const pending = async () => (await made.db.select().from(users).where(eq(users.id, user.id)))[0].walletPending;
  return { p, user, calls, pending };
}

describe("setting up a wallet behind the scenes", () => {
  it("everyone_waiting_shares_one_setup", async () => {
    const t = await setup();
    void t.p.start(t.user);
    await Promise.all([t.p.ready(t.user), t.p.ready(t.user), t.p.start(t.user)]);
    expect(t.calls).toEqual({ wallets: 1, minted: 1 });
    expect(await t.pending()).toBe(false);
    await t.p.ready(t.user); // nothing left to do
    expect(t.calls.wallets).toBe(1);
  });

  it("a_failed_try_is_repeated_without_paying_twice", async () => {
    let tries = 0;
    const t = await setup({
      createWallet: async () => {
        if (++tries < 3) throw new Error("busy");
        return "C";
      },
    });
    await t.p.start(t.user);
    expect(tries).toBe(3);
    expect(t.calls.minted).toBe(1);
  });

  it("a_restart_finishes_what_was_half_done", async () => {
    const t = await setup();
    await t.p.resume();
    await t.p.ready(t.user);
    expect(await t.pending()).toBe(false);
  });

  it("if_it_cannot_be_set_up_the_user_is_told_and_can_retry", async () => {
    let down = true;
    const t = await setup({
      createWallet: async () => {
        if (down) throw new Error("down");
        return "C";
      },
    });
    await expect(t.p.ready(t.user)).rejects.toThrow(/longer than usual/);
    expect(await t.pending()).toBe(true);
    down = false;
    await t.p.ready(t.user);
    expect(await t.pending()).toBe(false);
  });
});
