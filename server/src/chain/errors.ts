/** Contract error codes from contracts/markets/src/lib.rs. */
export const ContractError = {
  MarketExists: 2,
  NotOpen: 5,
  Closed: 8,
  OverMaxBet: 9,
  Slippage: 10,
  TooEarly: 11,
  AlreadyResolved: 12,
  NotResolved: 14,
} as const;

/** Sent, or maybe sent, with no answer yet: it could still land, so never treat it as a failure. */
export class OutcomeUnknownError extends Error {
  constructor(readonly hash: string) {
    super(`tx ${hash} not included or refused yet`);
  }
}

/** A contract call refused at simulation, with the contract's error code when it has one. */
export class ContractCallError extends Error {
  readonly code?: number;
  constructor(raw: string) {
    super(raw);
    const m = /Error\(Contract, #(\d+)\)/.exec(raw);
    this.code = m ? Number(m[1]) : undefined;
  }
}

/** We won't pay for this call. `retryInMs` is set when it's only a matter of waiting. */
export class SponsorRefused extends Error {
  constructor(
    message: string,
    readonly retryInMs?: number,
  ) {
    super(message);
  }
}
