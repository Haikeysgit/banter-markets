/** Contract error codes from contracts/markets/src/lib.rs. */
export const ContractError = {
  NotOpen: 5,
  Closed: 8,
  OverMaxBet: 9,
  Slippage: 10,
  TooEarly: 11,
  AlreadyResolved: 12,
  NotResolved: 14,
} as const;

/** A contract call refused at simulation, with the contract's error code when it has one. */
export class ContractCallError extends Error {
  readonly code?: number;
  constructor(raw: string) {
    super(raw);
    const m = /Error\(Contract, #(\d+)\)/.exec(raw);
    this.code = m ? Number(m[1]) : undefined;
  }
}
