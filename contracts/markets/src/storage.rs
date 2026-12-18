//! Storage keys and helpers. Persistent entries get their TTL extended on every write.

use soroban_sdk::{contracttype, Address, BytesN, Env};

use crate::{Config, Error, Market, Position};

const DAY: u32 = 17_280; // ledgers, at about 5 s each
const BUMP_TO: u32 = 60 * DAY;
const BUMP_WHEN_BELOW: u32 = 14 * DAY;

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Cfg,
    Market(BytesN<32>),
    Pos(BytesN<32>, Address),
    Paid(BytesN<32>, Address),
}

pub fn is_paid(env: &Env, id: &BytesN<32>, who: &Address) -> bool {
    env.storage()
        .persistent()
        .has(&DataKey::Paid(id.clone(), who.clone()))
}

pub fn set_paid(env: &Env, id: &BytesN<32>, who: &Address) {
    let key = DataKey::Paid(id.clone(), who.clone());
    env.storage().persistent().set(&key, &true);
    env.storage()
        .persistent()
        .extend_ttl(&key, BUMP_WHEN_BELOW, BUMP_TO);
}

pub fn config(env: &Env) -> Result<Config, Error> {
    env.storage()
        .instance()
        .get(&DataKey::Cfg)
        .ok_or(Error::NotInit)
}

pub fn set_config(env: &Env, cfg: &Config) {
    env.storage().instance().set(&DataKey::Cfg, cfg);
    env.storage()
        .instance()
        .extend_ttl(BUMP_WHEN_BELOW, BUMP_TO);
}

pub fn has_market(env: &Env, id: &BytesN<32>) -> bool {
    env.storage().persistent().has(&DataKey::Market(id.clone()))
}

pub fn market(env: &Env, id: &BytesN<32>) -> Result<Market, Error> {
    env.storage()
        .persistent()
        .get(&DataKey::Market(id.clone()))
        .ok_or(Error::NoMarket)
}

pub fn set_market(env: &Env, id: &BytesN<32>, m: &Market) {
    let key = DataKey::Market(id.clone());
    env.storage().persistent().set(&key, m);
    env.storage()
        .persistent()
        .extend_ttl(&key, BUMP_WHEN_BELOW, BUMP_TO);
    env.storage()
        .instance()
        .extend_ttl(BUMP_WHEN_BELOW, BUMP_TO);
}

pub fn position(env: &Env, id: &BytesN<32>, who: &Address) -> Position {
    env.storage()
        .persistent()
        .get(&DataKey::Pos(id.clone(), who.clone()))
        .unwrap_or(Position {
            yes: 0,
            no: 0,
            paid_in: 0,
        })
}

pub fn set_position(env: &Env, id: &BytesN<32>, who: &Address, p: &Position) {
    let key = DataKey::Pos(id.clone(), who.clone());
    env.storage().persistent().set(&key, p);
    env.storage()
        .persistent()
        .extend_ttl(&key, BUMP_WHEN_BELOW, BUMP_TO);
}
