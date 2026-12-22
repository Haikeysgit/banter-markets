// Sending from shared accounts: never two at once from one account, never the same thing twice.
import { Account, Asset, Keypair, Networks, Operation, type Transaction } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";

import { OutcomeUnknownError } from "../src/chain/errors.js";
import { Lane, LanePool, type LaneRpc } from "../src/chain/lanes.js";

const op = () => Operation.payment({ destination: Keypair.random().publicKey(), asset: Asset.native(), amount: "1" });
const fast = { firstCheckMs: 1, checkEveryMs: 1, timeoutMs: 200, retryMs: 1 };

/** A network that lands each transaction after two checks and records what it was sent. */
function network(over: { send?: (n: number) => string; status?: (n: number) => string; ledgerTime?: () => number } = {}) {
  const sent: { source: string; seq: string }[] = [];
  const log = { reads: 0, inFlight: 0, most: 0, sent };
  const checks = new Map<string, number>();
  const client = {
    getAccount: async (id: string) => (log.reads++, new Account(id, "100")),
    sendTransaction: async (tx: Transaction) => {
      sent.push({ source: tx.source, seq: tx.sequence });
      const status = over.send?.(sent.length) ?? "PENDING";
      if (status === "PENDING") log.most = Math.max(log.most, ++log.inFlight);
      return { status, hash: `h${sent.length}` };
    },
    getTransaction: async (hash: string) => {
      const n = (checks.get(hash) ?? 0) + 1;
      checks.set(hash, n);
      const status = over.status?.(n) ?? (n < 2 ? "NOT_FOUND" : "SUCCESS");
      if (status !== "NOT_FOUND") log.inFlight--;
      return { status, latestLedgerCloseTime: over.ledgerTime?.() ?? 0 };
    },
  };
  return { rpc: client as unknown as LaneRpc, log };
}
const lane = (n: ReturnType<typeof network>, key = Keypair.random()) => new Lane(key, n.rpc, Networks.TESTNET, fast);

describe("one account's lane", () => {
  it("sends_one_at_a_time_with_consecutive_numbers", async () => {
    const n = network();
    const l = lane(n);
    await Promise.all([1, 2, 3, 4].map(() => l.send(op(), { simulate: false })));
    expect(n.log.sent.map((s) => s.seq)).toEqual(["101", "102", "103", "104"]);
    expect(n.log.most).toBe(1);
    expect(n.log.reads).toBe(1); // the number is remembered, not read each time
  });

  it("tells_the_caller_as_soon_as_it_is_accepted", async () => {
    const n = network();
    const events: string[] = [];
    await lane(n).send(op(), { simulate: false, onSent: (h) => events.push(`sent ${h}`) }).then((r) => events.push(`landed ${r.hash}`));
    expect(events).toEqual(["sent h1", "landed h1"]);
  });

  it("retries_when_the_network_did_not_take_it", async () => {
    const n = network({ send: (i) => (i === 1 ? "TRY_AGAIN_LATER" : i === 2 ? "ERROR" : "PENDING") });
    await lane(n).send(op(), { simulate: false });
    expect(n.log.sent).toHaveLength(3);
    expect(n.log.reads).toBe(3); // the number is checked again after each refusal
  });

  it("never_resends_something_that_was_accepted", async () => {
    const n = network({ status: () => "NOT_FOUND" });
    const l = lane(n);
    await expect(l.send(op(), { simulate: false })).rejects.toThrow(/not included/);
    expect(n.log.sent).toHaveLength(1);
  });

  it("a_failure_does_not_block_the_next_one", async () => {
    let first = true;
    const n = network({ status: () => (first ? ((first = false), "FAILED") : "SUCCESS") });
    const l = lane(n);
    const [a, b] = await Promise.allSettled([l.send(op(), { simulate: false }), l.send(op(), { simulate: false })]);
    expect(a.status).toBe("rejected");
    expect(b.status).toBe("fulfilled");
    expect(n.log.sent.map((s) => s.seq)).toEqual(["101", "102"]); // a failed transaction still used its number
  });

  it("someone_waiting_goes_ahead_of_background_work", async () => {
    const n = network();
    const l = lane(n);
    const done: string[] = [];
    const go = (name: string, urgent = false) => l.send(op(), { simulate: false, urgent }).then(() => done.push(name));
    await Promise.all([go("running"), go("background 1"), go("background 2"), go("person", true)]);
    expect(done).toEqual(["running", "person", "background 1", "background 2"]);
  });
});

describe("never claims to know what it doesn't", () => {
  it("a_dropped_reply_is_followed_up_not_called_a_failure", async () => {
    // The network took it, but the answer never reached us.
    const n = network({
      send: () => {
        throw new Error("socket hang up");
      },
    });
    const r = await lane(n).send(op(), { simulate: false });
    expect(r.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(n.log.sent).toHaveLength(1);
  });

  it("the_hash_is_saved_before_anything_is_sent", async () => {
    const n = network();
    const saved: { hash: string; sentSoFar: number }[] = [];
    const beforeSend = async (hash: string) => {
      await new Promise((r) => setTimeout(r, 5));
      saved.push({ hash, sentSoFar: n.log.sent.length });
    };
    await lane(n).send(op(), { simulate: false, beforeSend });
    expect(saved).toEqual([{ hash: expect.stringMatching(/^[0-9a-f]{64}$/), sentSoFar: 0 }]);
  });

  it("a_hiccup_while_only_reading_is_tried_again", async () => {
    const n = network();
    let reads = 0;
    const flaky = {
      ...n.rpc,
      getAccount: async (id: string) => {
        if (++reads < 3) throw new Error("503 from the node");
        return n.rpc.getAccount(id);
      },
    } as LaneRpc;
    await new Lane(Keypair.random(), flaky, Networks.TESTNET, fast).send(op(), { simulate: false });
    expect(n.log.sent).toHaveLength(1);
  });

  it("nothing_is_sent_when_the_hash_cannot_be_saved", async () => {
    const n = network();
    const beforeSend = async () => {
      throw new Error("database down");
    };
    await expect(lane(n).send(op(), { simulate: false, beforeSend })).rejects.toThrow("database down");
    expect(n.log.sent).toHaveLength(0);
  });

  it("no_answer_in_time_is_unknown_not_failed", async () => {
    const n = network({ status: () => "NOT_FOUND" });
    await expect(lane(n).send(op(), { simulate: false })).rejects.toBeInstanceOf(OutcomeUnknownError);
  });

  it("past_its_time_limit_a_missing_transaction_is_certainly_dead", async () => {
    const n = network({ status: () => "NOT_FOUND", ledgerTime: () => Math.floor(Date.now() / 1000) + 120 });
    const e = await lane(n).send(op(), { simulate: false }).catch((x: Error) => x);
    expect(e).not.toBeInstanceOf(OutcomeUnknownError);
    expect((e as Error).message).toMatch(/expired/);
  });
});

describe("a pool of accounts", () => {
  it("people_betting_together_use_different_accounts", async () => {
    const n = network();
    const pool = new LanePool([lane(n), lane(n), lane(n)]);
    await Promise.all([1, 2, 3].map(() => pool.send(op(), { simulate: false })));
    expect(new Set(n.log.sent.map((s) => s.source)).size).toBe(3);
    expect(n.log.most).toBe(3);
  });
});
