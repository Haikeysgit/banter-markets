// Stellar testnet connection and transaction helpers shared by the server and scripts.
import {
  Account,
  BASE_FEE,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  rpc,
  xdr,
  type Transaction,
} from "@stellar/stellar-sdk";

import { Lane, type SendOpts } from "./lanes.js";

export const RPC_URL = process.env.STELLAR_RPC_URL ?? "https://soroban-testnet.stellar.org";
export const PASSPHRASE = Networks.TESTNET;
export const FRIENDBOT = "https://friendbot.stellar.org";
export const EXPLORER = "https://stellar.expert/explorer/testnet/tx/";

export const server = new rpc.Server(RPC_URL);

export type Sent = { hash: string; result: rpc.Api.GetSuccessfulTransactionResponse };

/** Fund a testnet account from friendbot. An account that already exists is fine. */
export async function friendbot(publicKey: string): Promise<void> {
  const res = await fetch(`${FRIENDBOT}/?addr=${encodeURIComponent(publicKey)}`);
  if (res.ok) return;
  const body = await res.text();
  if (res.status === 400 && /already funded|createAccountAlreadyExist/i.test(body)) return;
  throw new Error(`friendbot ${res.status}: ${body.slice(0, 200)}`);
}

/**
 * Build a one-operation transaction from a fresh copy of the source account.
 * A fresh copy matters: TransactionBuilder bumps the sequence on every build.
 */
export async function buildTx(source: string, op: xdr.Operation): Promise<Transaction> {
  const acct = await server.getAccount(source);
  return new TransactionBuilder(new Account(acct.accountId(), acct.sequenceNumber()), {
    fee: BASE_FEE,
    networkPassphrase: PASSPHRASE,
  })
    .addOperation(op)
    .setTimeout(60)
    .build();
}

/** The same, for simulation only: that ignores the sequence number, so there's no need to read it. */
export function buildSimTx(source: string, op: xdr.Operation): Transaction {
  return new TransactionBuilder(new Account(source, "0"), { fee: BASE_FEE, networkPassphrase: PASSPHRASE }).addOperation(op).setTimeout(60).build();
}

const lanes = new Map<string, Lane>();
/** The one lane every transaction from this account goes through. */
export function laneFor(key: Keypair): Lane {
  const id = key.publicKey();
  let l = lanes.get(id);
  if (!l) lanes.set(id, (l = new Lane(key, server, PASSPHRASE)));
  return l;
}

/** Simulate, sign with the source (it pays the fee), submit and wait. */
export function submitOp(source: Keypair, op: xdr.Operation, o?: SendOpts): Promise<Sent> {
  return laneFor(source).send(op, o);
}

/** Classic (non-contract) operation: sign and submit without simulation. */
export function submitClassic(source: Keypair, op: xdr.Operation): Promise<Sent> {
  return laneFor(source).send(op, { simulate: false });
}

export async function sendAndWait(tx: Transaction): Promise<Sent> {
  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR") {
    throw new Error(`send rejected: ${sent.errorResult?.toXDR("base64") ?? "unknown"}`);
  }
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    const res = await server.getTransaction(sent.hash);
    if (res.status === rpc.Api.GetTransactionStatus.SUCCESS) return { hash: sent.hash, result: res };
    if (res.status === rpc.Api.GetTransactionStatus.FAILED) {
      throw new Error(`tx ${sent.hash} failed on-chain`);
    }
  }
  throw new Error(`tx ${sent.hash} not confirmed after 60 s`);
}

/** Read-only contract call through simulation. */
export async function simulateRead(source: string, op: xdr.Operation): Promise<xdr.ScVal> {
  const sim = await server.simulateTransaction(buildSimTx(source, op));
  if (rpc.Api.isSimulationError(sim)) throw new Error(`simulation failed: ${sim.error}`);
  if (!sim.result) throw new Error("simulation returned no result");
  return sim.result.retval;
}

export { Operation };
