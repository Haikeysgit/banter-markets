//! Contract events. The indexer reads these; it is the only writer of the app's bet table.

use soroban_sdk::{contractevent, BytesN};

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MarketCreated {
    #[topic]
    pub market_id: BytesN<32>,
    pub close_ts: u64,
    pub liquidity: i128,
    pub p0_bps: u32,
}
