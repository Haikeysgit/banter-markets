// Contract calls: as a plain account (it signs and pays), or as a smart account whose owner
// signs the auth entries while the sponsor builds, pays for and submits the transaction.
import { Keypair, Operation, TransactionBuilder, rpc, xdr, type Transaction } from "@stellar/stellar-sdk";

import { PASSPHRASE, buildTx, sendAndWait, server, submitOp, type Sent } from "./network.js";
import { signForAccount } from "./smartAccount.js";

export function call(contract: string, fn: string, args: xdr.ScVal[], auth?: xdr.SorobanAuthorizationEntry[]) {
  return Operation.invokeContractFunction({ contract, function: fn, args, auth });
}

/** Call as `source`, which authorises and pays. */
export function invokeAs(source: Keypair, contract: string, fn: string, args: xdr.ScVal[]): Promise<Sent> {
  return submitOp(source, call(contract, fn, args));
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
