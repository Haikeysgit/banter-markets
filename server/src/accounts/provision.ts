// Setting up a new wallet while its owner is already looking around. Its address is known before it
// exists, so sign-up answers at once; the deploy and the first $1,000 then land side by side, about
// five seconds later. Anything that needs the money waits for exactly that.
import { eq } from "drizzle-orm";

import type { Db } from "../db/client.js";
import { users } from "../db/schema.js";
import { HttpError, grantFaucet, type Chain } from "./service.js";
import type { SignerInput } from "./signers.js";

type User = typeof users.$inferSelect;

export class Provisioner {
  private going = new Map<string, Promise<void>>();

  constructor(
    private d: { db: Db; chain: Chain; now: () => Date; log?: (msg: string, err?: unknown) => void; retryMs?: number },
  ) {}

  /** Start (or join) setting up this user's wallet. */
  start(user: User): Promise<void> {
    let p = this.going.get(user.id);
    if (!p) {
      p = this.setUp(user).finally(() => this.going.delete(user.id));
      p.catch(() => {}); // whoever needs the wallet hears about it from ready()
      this.going.set(user.id, p);
    }
    return p;
  }

  private async setUp(user: User) {
    const log = this.d.log ?? ((m: string, e?: unknown) => console.error(m, e ?? ""));
    const signer = { kind: user.signerKind, publicKey: user.signerPublicKey, credentialId: user.credentialId } as SignerInput;
    const deploy = async () => {
      for (let i = 0; ; i++) {
        try {
          await this.d.chain.createWallet(signer);
          return;
        } catch (e) {
          log(`wallet setup failed for ${user.handle} (try ${i + 1})`, e);
          if (i >= 2) throw e;
          await new Promise((r) => setTimeout(r, (this.d.retryMs ?? 2_000) * (i + 1)));
        }
      }
    };
    // A faucet hiccup doesn't undo the wallet: the money can be claimed from Add money.
    const fund = grantFaucet(this.d.db, this.d.chain, user.id, this.d.now()).catch((e) => log(`first top-up failed for ${user.handle}`, e));
    await Promise.all([deploy(), fund]);
    await this.d.db.update(users).set({ walletPending: false }).where(eq(users.id, user.id));
  }

  /** Resolves once this user's wallet can be used. */
  async ready(user: User): Promise<void> {
    if (!user.walletPending && !this.going.has(user.id)) return;
    const [now] = await this.d.db.select().from(users).where(eq(users.id, user.id));
    if (!now?.walletPending) return;
    try {
      await this.start(now);
    } catch {
      throw new HttpError(503, "Your wallet is taking longer than usual to set up. Try again in a minute.");
    }
  }

  /** After a restart: finish anyone who was half way. */
  async resume(): Promise<void> {
    for (const u of await this.d.db.select().from(users).where(eq(users.walletPending, true))) void this.start(u).catch(() => {});
  }
}
