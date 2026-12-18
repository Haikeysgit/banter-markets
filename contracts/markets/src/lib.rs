//! Banter Markets: friend-circle football prediction markets on Stellar.
//!
//! Each market is a binary fixed-product market maker funded by the house.
//! Bets buy YES or NO shares; each winning share pays 1 unit of the token.
#![no_std]

mod events;
mod fpmm;
mod storage;

#[cfg(test)]
mod test;

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, panic_with_error, token, Address,
    BytesN, Env,
};

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Side {
    Yes,
    No,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Outcome {
    Yes,
    No,
    Void,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Status {
    Open,
    Closed,
    Resolved(Outcome),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Market {
    pub close_ts: u64,
    pub y: i128,
    pub n: i128,
    pub status: Status,
    pub meta_hash: BytesN<32>,
    pub liquidity: i128,
}

/// A holder's stake in one market. `paid_in` is what a void refunds.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Position {
    pub yes: i128,
    pub no: i128,
    pub paid_in: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    pub admin: Address,
    pub usdc: Address,
    pub resolver: Address,
    pub house: Address,
    pub max_bet: i128,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    NotInit = 1,
    MarketExists = 2,
    NoMarket = 3,
    BadParams = 4,
    NotOpen = 5,
    CloseNotEarlier = 6,
    MathOverflow = 7,
}

#[contract]
pub struct Markets;

#[contractimpl]
impl Markets {
    /// Runs once, in the deploy transaction, so setup cannot be front-run.
    pub fn __constructor(
        env: Env,
        admin: Address,
        usdc: Address,
        resolver: Address,
        house: Address,
        max_bet: i128,
    ) {
        if max_bet <= 0 {
            panic_with_error!(&env, Error::BadParams);
        }
        storage::set_config(
            &env,
            &Config {
                admin,
                usdc,
                resolver,
                house,
                max_bet,
            },
        );
    }

    pub fn config(env: Env) -> Result<Config, Error> {
        storage::config(&env)
    }

    /// Open a market. The house funds it with `liquidity` and sets the opening chance.
    pub fn create_market(
        env: Env,
        market_id: BytesN<32>,
        close_ts: u64,
        liquidity: i128,
        p0_bps: u32,
        meta_hash: BytesN<32>,
    ) -> Result<(), Error> {
        let cfg = storage::config(&env)?;
        cfg.house.require_auth();
        if storage::has_market(&env, &market_id) {
            return Err(Error::MarketExists);
        }
        if liquidity <= 0 || close_ts <= env.ledger().timestamp() {
            return Err(Error::BadParams);
        }
        let (y, n, left_side, leftover) =
            fpmm::open_reserves(liquidity, p0_bps).ok_or(Error::MathOverflow)?;

        token::Client::new(&env, &cfg.usdc).transfer(
            &cfg.house,
            &env.current_contract_address(),
            &liquidity,
        );

        storage::set_market(
            &env,
            &market_id,
            &Market {
                close_ts,
                y,
                n,
                status: Status::Open,
                meta_hash,
                liquidity,
            },
        );
        // The house holds the shares not placed in the pool, and its funding is what a void returns.
        let (yes, no) = match left_side {
            Side::Yes => (leftover, 0),
            Side::No => (0, leftover),
        };
        storage::set_position(
            &env,
            &market_id,
            &cfg.house,
            &Position {
                yes,
                no,
                paid_in: liquidity,
            },
        );
        events::MarketCreated {
            market_id,
            close_ts,
            liquidity,
            p0_bps,
        }
        .publish(&env);
        Ok(())
    }

    pub fn market(env: Env, market_id: BytesN<32>) -> Result<Market, Error> {
        storage::market(&env, &market_id)
    }

    /// Shares (the payout if `side` wins) that `amount` would buy now.
    pub fn quote(env: Env, market_id: BytesN<32>, side: Side, amount: i128) -> Result<i128, Error> {
        let m = storage::market(&env, &market_id)?;
        if m.status != Status::Open || env.ledger().timestamp() >= m.close_ts {
            return Err(Error::NotOpen);
        }
        if amount <= 0 {
            return Err(Error::BadParams);
        }
        fpmm::buy_out(m.y, m.n, side, amount)
            .map(|(out, _, _)| out)
            .ok_or(Error::MathOverflow)
    }

    pub fn price_bps(env: Env, market_id: BytesN<32>) -> Result<(u32, u32), Error> {
        let m = storage::market(&env, &market_id)?;
        Ok(fpmm::price_bps(m.y, m.n))
    }

    /// Move the close earlier (for example, a kickoff brought forward). Never later.
    pub fn set_close(env: Env, market_id: BytesN<32>, close_ts: u64) -> Result<(), Error> {
        let cfg = storage::config(&env)?;
        cfg.house.require_auth();
        let mut m = storage::market(&env, &market_id)?;
        if m.status != Status::Open {
            return Err(Error::NotOpen);
        }
        if close_ts >= m.close_ts {
            return Err(Error::CloseNotEarlier);
        }
        m.close_ts = close_ts;
        storage::set_market(&env, &market_id, &m);
        Ok(())
    }
}
