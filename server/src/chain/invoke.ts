// Contract calls: as a plain account (it signs and pays), or as a smart account whose owner
// signs the auth entries while the sponsor builds, pays for and submits the transaction.
import { Keypair, Operation, StrKey, TransactionBuilder, authorizeEntry, rpc, xdr, type Transaction } from "@stellar/stellar-sdk";

import { PASSPHRASE, buildSimTx, buildTx, sendAndWait, server, submitOp, type Sent } from "./network.js";
import { ContractCallError } from "./errors.js";
import type { LanePool, SendOpts } from "./lanes.js";
import { signForAccount } from "./smartAccount.js";

/** A source for simulations that is none of our accounts. */
const ANYONE = StrKey.encodeEd25519PublicKey(Buffer.alloc(32));

export function call(contract: string, fn: string, args: xdr.ScVal[], auth?: xdr.SorobanAuthorizationEntry[]) {
  return Operation.invokeContractFunction({ contract, function: fn, args, auth });
}

/** Call as `source`, which authorises and pays. */
export function invokeAs(source: Keypair, contract: string, fn: string, args: xdr.ScVal[], o?: SendOpts): Promise<Sent> {
  return submitOp(source, call(contract, fn, args), o);
}

/**
 * Do something as one of our own accounts, sent and paid for by whichever pool account is free.
 * The account signs the call itself rather than the transaction, so several people signing up or
 * opening markets at once don't queue behind its one sequence number.
 */
export async function sendAs(pool: LanePool, signer: Keypair, op: xdr.Operation, o?: SendOpts): Promise<Sent> {
  // Simulated from a different account, so the reply spells out what `signer` must authorise.
  const sim = await server.simulateTransaction(buildSimTx(ANYONE, op));
  if (rpc.Api.isSimulationError(sim)) throw new ContractCallError(sim.error);
  const until = sim.latestLedger + 60;
  const auth = await Promise.all((sim.result?.auth ?? []).map((e) => authorizeEntry(e, signer, until, PASSPHRASE)));
  const func = (op as any).body.invokeHostFunctionOp.hostFunction as xdr.HostFunction;
  return pool.send(Operation.invokeHostFunction({ func, auth }), o);
}

/**
 * Call as smart account `account` (owned by `owner`'s Ed25519 key). The sponsor is the
 * transaction source and pays the fee; the account holds no XLM. Throws the simulation
 * error (for example a contract error like OverMaxBet) without submitting anything.
 */
export async function invokeAsSmartAccount(
  sponsor: Keypair,
  account: string,
  owner: Keypair,
  contract: string,
  fn: string,
  args: xdr.ScVal[],
): Promise<Sent> {
  const first = await server.simulateTransaction(await buildTx(sponsor.publicKey(), call(contract, fn, args)));
  if (rpc.Api.isSimulationError(first)) throw new Error(`simulation failed: ${first.error}`);
  const signed = await signForAccount(first.result?.auth ?? [], account, owner);

  // Re-simulate with the signed entries so __check_auth runs and the footprint is exact.
  const tx = await buildTx(sponsor.publicKey(), call(contract, fn, args, signed));
  const second = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(second)) throw new Error(`simulation failed: ${second.error}`);
  const normalized = TransactionBuilder.fromXDR(tx.toXDR(), PASSPHRASE) as Transaction;
  const ready = rpc.assembleTransaction(normalized, second).build();
  ready.sign(sponsor);
  return sendAndWait(ready);
}
