// Sending transactions quickly without tripping over ourselves. The network holds one waiting
// transaction per source account, and each must carry the account's next sequence number, so two
// sent at once from the same account collide. A lane sends one at a time from one account and
// remembers the sequence number; a pool spreads sponsored calls (bets) over several accounts.
import { Account, BASE_FEE, TransactionBuilder, rpc, xdr, type Keypair, type Transaction } from "@stellar/stellar-sdk";

import { ContractCallError, OutcomeUnknownError } from "./errors.js";

export type LaneRpc = Pick<rpc.Server, "getAccount" | "simulateTransaction" | "sendTransaction" | "getTransaction">;
export type Landed = { hash: string; result: rpc.Api.GetSuccessfulTransactionResponse };
export type SendHooks = {
  /** Called with the hash and awaited before anything is sent, so it can always be looked up. */
  beforeSend?: (hash: string) => void | Promise<void>;
  /** Called the moment the network accepts it, a few seconds before it lands. */
  onSent?: (hash: string) => void;
};
export type SendOpts = SendHooks & {
  /** Contract calls are simulated for fees and footprint; classic operations aren't. */
  simulate?: boolean;
  /** Someone is waiting on screen: go ahead of background work. */
  urgent?: boolean;
};

/** Seconds a transaction stays valid once built. */
const TX_LIFE_S = 60;

export type LaneTiming = { firstCheckMs?: number; checkEveryMs?: number; timeoutMs?: number; retryMs?: number };

export class Lane {
  /** The last sequence number used, or undefined when it must be read again. */
  private seq: string | undefined;
  private waiting: { urgent: boolean; go: () => void }[] = [];
  private running = false;

  constructor(
    readonly key: Keypair,
    private rpc: LaneRpc,
    private passphrase: string,
    private t: LaneTiming = {},
  ) {}

  /** How many sends are running or waiting here. */
  get load() {
    return this.waiting.length + (this.running ? 1 : 0);
  }

  async send(op: xdr.Operation, o: SendOpts = {}): Promise<Landed> {
    await this.turn(!!o.urgent);
    try {
      return await this.sendNow(op, o);
    } finally {
      this.running = false;
      this.next();
    }
  }

  private turn(urgent: boolean): Promise<void> {
    return new Promise((go) => {
      const at = urgent ? this.waiting.findIndex((w) => !w.urgent) : -1;
      this.waiting.splice(at < 0 ? this.waiting.length : at, 0, { urgent, go });
      this.next();
    });
  }

  private next() {
    if (this.running) return;
    const w = this.waiting.shift();
    if (!w) return;
    this.running = true;
    w.go();
  }

  private async sendNow(op: xdr.Operation, o: SendOpts): Promise<Landed> {
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    for (let attempt = 0; ; attempt++) {
      const pk = this.key.publicKey();
      this.seq ??= (await this.read(() => this.rpc.getAccount(pk))).sequenceNumber();
      const account = new Account(pk, this.seq);
      let tx: Transaction = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: this.passphrase }).addOperation(op).setTimeout(TX_LIFE_S).build();
      if (o.simulate !== false) {
        const draft = tx;
        const sim = await this.read(() => this.rpc.simulateTransaction(draft));
        if (rpc.Api.isSimulationError(sim)) throw new ContractCallError(sim.error); // nothing was sent
        tx = rpc.assembleTransaction(TransactionBuilder.fromXDR(tx.toXDR(), this.passphrase) as Transaction, sim).build();
      }
      tx.sign(this.key);
      const hash = Buffer.from(tx.hash()).toString("hex");
      await o.beforeSend?.(hash);
      // If the reply gets lost, the network may well have it: follow it up like one it accepted.
      const sent = await this.rpc.sendTransaction(tx).catch(() => undefined);
      if (sent?.status === "TRY_AGAIN_LATER" || sent?.status === "ERROR") {
        // Not accepted, so nothing can land: read the sequence number again and retry.
        this.seq = undefined;
        if (attempt >= 3) throw new Error(`the network rejected the transaction (${sent.status}: ${sent.errorResult?.toXDR("base64") ?? "busy"})`);
        await sleep(this.t.retryMs ?? 1_000);
        continue;
      }
      // PENDING or DUPLICATE: it's in. From here a retry could send it twice, so only wait.
      this.seq = account.sequenceNumber();
      if (sent) o.onSent?.(sent.hash);
      return await this.land(sent?.hash ?? hash, Number(tx.timeBounds?.maxTime));
    }
  }

  /** Reading changes nothing, so a hiccup at the node is worth another try or two. */
  private async read<T>(ask: () => Promise<T>): Promise<T> {
    for (let i = 0; ; i++) {
      try {
        return await ask();
      } catch (e) {
        if (i >= 2) throw e;
        await new Promise((r) => setTimeout(r, (this.t.retryMs ?? 500) * (i + 1)));
      }
    }
  }

  private async land(hash: string, validUntil: number): Promise<Landed> {
    const deadline = Date.now() + (this.t.timeoutMs ?? 90_000); // outlasts the transaction itself
    let expired = false;
    await new Promise((r) => setTimeout(r, this.t.firstCheckMs ?? 1_500)); // it never lands sooner
    while (Date.now() < deadline) {
      const res = await this.rpc.getTransaction(hash).catch(() => undefined); // a dropped check isn't a failed transaction
      if (res?.status === rpc.Api.GetTransactionStatus.SUCCESS) return { hash, result: res };
      if (res?.status === rpc.Api.GetTransactionStatus.FAILED) throw new Error(`tx ${hash} failed on-chain`);
      // The ledger is past its time limit and doesn't have it: it can never land now.
      if (res && Number(res.latestLedgerCloseTime) > validUntil) {
        expired = true;
        break;
      }
      await new Promise((r) => setTimeout(r, this.t.checkEveryMs ?? 400));
    }
    this.seq = undefined; // it may never land, which would leave our count one ahead
    throw expired ? new Error(`tx ${hash} expired before the network included it`) : new OutcomeUnknownError(hash);
  }
}

export class LanePool {
  constructor(private lanes: Lane[]) {}

  add(lane: Lane) {
    this.lanes.push(lane);
  }

  get size() {
    return this.lanes.length;
  }

  /** Send from the least busy account. */
  send(op: xdr.Operation, o?: SendOpts): Promise<Landed> {
    return this.lanes.reduce((a, b) => (b.load < a.load ? b : a)).send(op, o);
  }
}
