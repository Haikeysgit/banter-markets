// A stand-in chain for browser end-to-end tests: same pricing curve as the contract (binary fixed-
// product market maker), real auth entries for the browser to check and sign, and bets written and
// announced the way the indexer does it. Never used by the real server.
import { Address, StrKey, nativeToScVal, scValToNative, xdr } from "@stellar/stellar-sdk";
import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";

import type { Chain } from "../accounts/service.js";
import type { SendHooks } from "../chain/lanes.js";
import type { SignerInput } from "../accounts/signers.js";
import type { Db } from "../db/client.js";
import { bets, markets, payouts, users } from "../db/schema.js";
import type { MarketsChain, Side } from "../markets/service.js";
import type { Hub } from "../stream/hub.js";

export const E2E_MARKETS = StrKey.encodeContract(createHash("sha256").update("e2e-markets").digest());
export const E2E_TOKEN = StrKey.encodeContract(createHash("sha256").update("e2e-token").digest());

type Pool = { y: bigint; n: bigint };

const i128 = (v: bigint) => nativeToScVal(v, { type: "i128" });
const call = (contract: string, fn: string, args: xdr.ScVal[], subs: xdr.SorobanAuthorizedInvocation[] = []) =>
  new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({ contractAddress: new Address(contract).toScAddress(), functionName: fn, args }),
    ),
    subInvocations: subs,
  });

function entryFor(account: string, root: xdr.SorobanAuthorizedInvocation) {
  const creds = new xdr.SorobanAddressCredentials({
    address: new Address(account).toScAddress(),
    nonce: xdr.Int64.fromString(String(Date.now())),
    signatureExpirationLedger: 0,
    signature: xdr.ScVal.scvVoid(),
  });
  return new xdr.SorobanAuthorizationEntry({ credentials: xdr.SorobanCredentials.sorobanCredentialsAddressV2(creds), rootInvocation: root }).toXDR("base64");
}

/** The entries came back signed by the browser (not the blank ones we handed out). */
function assertSigned(signedAuth: string[]) {
  for (const e of signedAuth) {
    const entry = xdr.SorobanAuthorizationEntry.fromXDR(e, "base64");
    if (entry.credentials.type !== "sorobanCredentialsAddressV2" || entry.credentials.addressV2.signature.toXDR("base64") === xdr.ScVal.scvVoid().toXDR("base64")) {
      throw new Error("fake chain: entry not signed");
    }
  }
}

export class FakeChain implements MarketsChain {
  private pools = new Map<string, Pool>();
  private balances = new Map<string, bigint>();
  private tx = 0;

  constructor(private db: Db, private hub: Hub) {}

  private nextHash() {
    return createHash("sha256").update(`tx${++this.tx}`).digest("hex");
  }

  /** What the app's Chain needs: wallets and the faucet. */
  accounts(): Chain {
    const address = (s: SignerInput) => StrKey.encodeContract(createHash("sha256").update(s.publicKey).digest());
    return {
      planWallet: address,
      createWallet: async (s: SignerInput) => {
        await new Promise((r) => setTimeout(r, 600)); // as the real chain does, sign-up doesn't wait for this
        return address(s);
      },
      mintTestUsd: async (to, amount) => {
        this.balances.set(to, (this.balances.get(to) ?? 0n) + amount);
        return this.nextHash();
      },
    };
  }

  async createMarket(m: { onchainId: Buffer; liquidity: bigint; p0Bps: number }) {
    // Opening reserves that price YES at p0: price_yes = n / (y + n).
    const n = (m.liquidity * BigInt(m.p0Bps)) / 10_000n;
    this.pools.set(Buffer.from(m.onchainId).toString("hex"), { y: m.liquidity - n, n });
    return this.nextHash();
  }

  private pool(id: Buffer) {
    const p = this.pools.get(Buffer.from(id).toString("hex"));
    if (!p) throw new Error(`fake chain: no such market ${Buffer.from(id).toString("hex")} (have ${[...this.pools.keys()].join(",")})`);
    return p;
  }

  /** Shares out for a bet, as the contract computes them. */
  private buyOut(p: Pool, side: Side, amount: bigint) {
    const k = p.y * p.n;
    const y = p.y + amount;
    const n = p.n + amount;
    if (side === "yes") {
      const keep = (k + n - 1n) / n;
      return { shares: y - keep, next: { y: keep, n } };
    }
    const keep = (k + y - 1n) / y;
    return { shares: n - keep, next: { y, n: keep } };
  }

  async quote(id: Buffer, side: Side, amount: bigint) {
    return this.buyOut(this.pool(id), side, amount).shares;
  }

  async priceBps(id: Buffer) {
    const p = this.pool(id);
    const yes = Number((p.n * 10_000n) / (p.y + p.n));
    return { yes, no: 10_000 - yes };
  }

  async prepareBuy(b: { buyer: string; onchainId: Buffer; side: Side; amount: bigint; minShares: bigint }) {
    const buyer = new Address(b.buyer).toScVal();
    const side = xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(b.side === "yes" ? "Yes" : "No")]);
    const args = [buyer, xdr.ScVal.scvBytes(b.onchainId), side, i128(b.amount), i128(b.minShares)];
    const transfer = call(E2E_TOKEN, "transfer", [buyer, new Address(E2E_MARKETS).toScVal(), i128(b.amount)]);
    const fn = xdr.HostFunction.hostFunctionTypeInvokeContract(
      new xdr.InvokeContractArgs({ contractAddress: new Address(E2E_MARKETS).toScAddress(), functionName: "buy", args }),
    );
    return { authEntries: [entryFor(b.buyer, call(E2E_MARKETS, "buy", args, [transfer]))], invocation: fn.toXDR("base64"), expirationLedger: 1_000_000 };
  }

  async submitBuy(signedAuth: string[], invocation: string, _caller?: unknown, hooks?: SendHooks) {
    assertSigned(signedAuth);
    const fn = xdr.HostFunction.fromXDR(invocation, "base64");
    if (fn.type !== "hostFunctionTypeInvokeContract") throw new Error("fake chain: not a call");
    const [buyer, idBytes, sideV, amount, minShares] = fn.invokeContract.args.map((a) => scValToNative(a)) as [string, Buffer, string[], bigint, bigint];
    const id = Buffer.from(idBytes);
    const side: Side = sideV[0] === "Yes" ? "yes" : "no";
    const bal = this.balances.get(buyer) ?? 0n;
    if (amount > bal) throw new Error("fake chain: balance");
    const { shares, next } = this.buyOut(this.pool(id), side, amount);
    if (shares < minShares) throw new Error("HostError: Error(Contract, #10)"); // slippage, as the contract says it
    this.pools.set(Buffer.from(id).toString("hex"), next);
    this.balances.set(buyer, bal - amount);
    const hash = this.nextHash();
    if (hooks) {
      await hooks.beforeSend?.(hash);
      hooks.onSent?.(hash); // accepted now, confirmed a little later
      await new Promise((r) => setTimeout(r, 400));
    }
    await this.index(id, buyer, side, amount, shares, hash);
    return { hash, shares };
  }

  /** What the indexer would do on bet_placed: write the bet and announce it. */
  private async index(id: Buffer, buyer: string, side: Side, amount: bigint, shares: bigint, txHash: string) {
    const [m] = await this.db.select().from(markets).where(eq(markets.onchainId, id));
    const [u] = await this.db.select().from(users).where(eq(users.accountAddress, buyer));
    if (!m || !u) return;
    const yesBps = (await this.priceBps(id)).yes;
    await this.db.insert(bets).values({ marketId: m.id, userId: u.id, side, amount, shares, yesBpsAfter: yesBps, txHash });
    const channel = m.circleId ? `circle:${m.circleId}` : "global";
    this.hub.publish(channel, { type: "bet", data: { marketId: m.id, handle: u.handle, side, amount: String(amount), shares: String(shares), yesBps, txHash } });
    this.hub.publish(channel, { type: "odds", data: { marketId: m.id, yesBps, noBps: 10_000 - yesBps } });
  }

  async balanceOf(address: string) {
    return this.balances.get(address) ?? 0n;
  }

  /** Resolve, pay out and move close, as the contract does, recorded the way the indexer would. */
  resolverChain() {
    const outcomes = new Map<string, "yes" | "no" | "void">();
    return {
      resolve: async (id: Buffer, outcome: "yes" | "no" | "void") => {
        const key = Buffer.from(id).toString("hex");
        if (outcomes.has(key)) throw new Error("HostError: Error(Contract, #12)");
        outcomes.set(key, outcome);
        const hash = this.nextHash();
        const [m] = await this.db.select().from(markets).where(eq(markets.onchainId, Buffer.from(id)));
        if (m) {
          const status = outcome === "void" ? "void" : (`resolved_${outcome}` as const);
          await this.db.update(markets).set({ status, resolvedTx: hash }).where(eq(markets.id, m.id));
          this.hub.publish(m.circleId ? `circle:${m.circleId}` : "global", { type: "resolved", data: { marketId: m.id, outcome, txHash: hash } });
          for (const { userId } of await this.db.selectDistinct({ userId: bets.userId }).from(bets).where(eq(bets.marketId, m.id))) this.hub.publish("global", { type: "result", data: { marketId: m.id }, to: userId });
        }
        return hash;
      },
      payout: async (id: Buffer, addresses: string[]) => {
        const outcome = outcomes.get(Buffer.from(id).toString("hex"));
        if (!outcome) throw new Error("HostError: Error(Contract, #14)");
        const [m] = await this.db.select().from(markets).where(eq(markets.onchainId, Buffer.from(id)));
        const hash = this.nextHash();
        for (const a of addresses) {
          const [u] = await this.db.select().from(users).where(eq(users.accountAddress, a));
          if (!u || !m) continue;
          const mine = await this.db.select().from(bets).where(and(eq(bets.marketId, m.id), eq(bets.userId, u.id)));
          const amount = mine.reduce((t, b) => t + (outcome === "void" ? b.amount : b.side === outcome ? b.shares : 0n), 0n);
          this.balances.set(a, (this.balances.get(a) ?? 0n) + amount);
          await this.db.insert(payouts).values({ eventId: `${hash}:${a}`, marketId: m.id, userId: u.id, address: a, amount, txHash: hash }).onConflictDoNothing();
          this.hub.publish("global", { type: "paid", data: { marketId: m.id }, to: u.id });
        }
        return hash;
      },
      setClose: async () => this.nextHash(),
    };
  }
}
