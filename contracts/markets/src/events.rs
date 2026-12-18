//! Contract events. The indexer reads these; it is the only writer of the app's bet table.

use soroban_sdk::{contractevent, Address, BytesN};

use crate::{Outcome, Side};

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BetPlaced {
    #[topic]
    pub market_id: BytesN<32>,
    #[topic]
    pub user: Address,
    pub side: Side,
    pub amount: i128,
    pub shares: i128,
    pub yes_bps_after: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Resolved {
    #[topic]
    pub market_id: BytesN<32>,
    pub outcome: Outcome,
    pub evidence_hash: BytesN<32>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Paid {
    #[topic]
    pub market_id: BytesN<32>,
    #[topic]
    pub user: Address,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MarketCreated {
    #[topic]
    pub market_id: BytesN<32>,
    pub close_ts: u64,
    pub liquidity: i128,
    pub p0_bps: u32,
}
