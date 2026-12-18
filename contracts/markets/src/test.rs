extern crate std;

use crate::fpmm::{buy_out, open_reserves, price_bps};
use crate::{Error, Market, Markets, MarketsClient, Side, Status};
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    token, Address, BytesN, Env,
};

/// 100 test USD in stroops (7 decimals).
const L: i128 = 1_000_000_000;
/// $500 per bet (owner, 2026-12-18).
const MAX_BET: i128 = 5_000_000_000;
const NOW: u64 = 1_800_000_000;

struct Setup {
    env: Env,
    client: MarketsClient<'static>,
    house: Address,
    usdc: Address,
}

fn setup() -> Setup {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(NOW);
    let admin = Address::generate(&env);
    let resolver = Address::generate(&env);
    let house = Address::generate(&env);
    let usdc = env.register_stellar_asset_contract_v2(admin.clone()).address();
    token::StellarAssetClient::new(&env, &usdc).mint(&house, &(100 * L));
    // Configured by the constructor in the deploy transaction itself, so no one can front-run setup.
    let id = env.register(
        Markets,
        (admin.clone(), usdc.clone(), resolver.clone(), house.clone(), MAX_BET),
    );
    let client = MarketsClient::new(&env, &id);
    Setup { env, client, house, usdc }
}

fn mid(env: &Env, n: u8) -> BytesN<32> {
    BytesN::from_array(env, &[n; 32])
}

fn meta(env: &Env) -> BytesN<32> {
    BytesN::from_array(env, &[7; 32])
}

// ---------- pure maths ----------

#[test]
fn open_50_50_gives_equal_reserves() {
    assert_eq!(open_reserves(L, 5000), Some((L, L, Side::No, 0)));
}

#[test]
fn open_clamps_p0() {
    assert_eq!(open_reserves(L, 200), open_reserves(L, 1000));
    assert_eq!(open_reserves(L, 9900), open_reserves(L, 9000));
}

#[test]
fn price_after_open_matches_p0() {
    for p0 in [1000u32, 3000, 5000, 7000, 9000] {
        let (y, n, _, _) = open_reserves(L, p0).unwrap();
        let (yes, no) = price_bps(y, n);
        assert_eq!(yes + no, 10_000);
        assert!(
            (yes as i64 - p0 as i64).abs() <= 1,
            "p0 {p0} opened at {yes}"
        );
    }
}

#[test]
fn open_leftover_goes_to_the_cheaper_side() {
    // p0 = 30%: YES reserve is the full pot, the house keeps the NO shares not in the pool.
    let (y, n, side, left) = open_reserves(L, 3000).unwrap();
    assert_eq!(y, L);
    assert_eq!(side, Side::No);
    assert_eq!(left, L - n);
    // p0 = 70%: mirror.
    let (y, n, side, left) = open_reserves(L, 7000).unwrap();
    assert_eq!(n, L);
    assert_eq!(side, Side::Yes);
    assert_eq!(left, L - y);
}

#[test]
fn buy_yes_moves_price_up() {
    let (y, n, _, _) = open_reserves(L, 5000).unwrap();
    let a = 100_000_000;
    let (out, y2, n2) = buy_out(y, n, Side::Yes, a).unwrap();
    assert!(price_bps(y2, n2).0 > 5000);
    assert!(out > a, "a YES share below $1 must give more shares than dollars");
    let (out_no, y3, n3) = buy_out(y, n, Side::No, a).unwrap();
    assert!(price_bps(y3, n3).0 < 5000);
    assert_eq!(out_no, out, "symmetric market, symmetric buy");
}

#[test]
fn buy_out_rounds_toward_pool() {
    // y*n = 100 is not divisible by n2 = 13: y2 = ceil(100/13) = 8, out = 10 + 3 - 8 = 5.
    assert_eq!(buy_out(10, 10, Side::Yes, 3), Some((5, 8, 13)));
    assert_eq!(buy_out(10, 10, Side::No, 3), Some((5, 13, 8)));
    // The product never shrinks, so the pool never pays out more than it holds.
    let (_, y2, n2) = buy_out(10, 10, Side::Yes, 3).unwrap();
    assert!(y2 * n2 >= 10 * 10);
}

#[test]
fn buy_out_refuses_bad_input() {
    assert_eq!(buy_out(L, L, Side::Yes, 0), None);
    assert_eq!(buy_out(L, L, Side::Yes, -1), None);
    assert_eq!(buy_out(0, L, Side::Yes, 1), None);
    assert_eq!(buy_out(i128::MAX, i128::MAX, Side::Yes, 1), None);
}

// ---------- contract ----------

#[test]
fn create_market_requires_house_auth() {
    let s = setup();
    s.env.set_auths(&[]);
    let res = s
        .client
        .try_create_market(&mid(&s.env, 1), &(NOW + 3600), &L, &5000, &meta(&s.env));
    assert!(res.is_err());
}

#[test]
fn create_market_takes_liquidity_from_house() {
    let s = setup();
    let tok = token::Client::new(&s.env, &s.usdc);
    let before = tok.balance(&s.house);
    s.client
        .create_market(&mid(&s.env, 1), &(NOW + 3600), &L, &4000, &meta(&s.env));
    assert_eq!(tok.balance(&s.house), before - L);
    assert_eq!(tok.balance(&s.client.address), L);
    let m: Market = s.client.market(&mid(&s.env, 1));
    let (y, n, _, _) = open_reserves(L, 4000).unwrap();
    assert_eq!((m.y, m.n, m.liquidity, m.status), (y, n, L, Status::Open));
}

#[test]
fn create_market_twice_fails() {
    let s = setup();
    s.client
        .create_market(&mid(&s.env, 1), &(NOW + 3600), &L, &5000, &meta(&s.env));
    let res = s
        .client
        .try_create_market(&mid(&s.env, 1), &(NOW + 3600), &L, &5000, &meta(&s.env));
    assert_eq!(res, Err(Ok(Error::MarketExists)));
}

#[test]
fn create_market_rejects_bad_params() {
    let s = setup();
    let past = s
        .client
        .try_create_market(&mid(&s.env, 1), &(NOW - 1), &L, &5000, &meta(&s.env));
    assert_eq!(past, Err(Ok(Error::BadParams)));
    let empty = s
        .client
        .try_create_market(&mid(&s.env, 2), &(NOW + 3600), &0, &5000, &meta(&s.env));
    assert_eq!(empty, Err(Ok(Error::BadParams)));
}

#[test]
fn quote_equals_shares_from_buy_out() {
    let s = setup();
    s.client
        .create_market(&mid(&s.env, 1), &(NOW + 3600), &L, &4000, &meta(&s.env));
    let m = s.client.market(&mid(&s.env, 1));
    for (side, a) in [(Side::Yes, 1i128), (Side::Yes, 123_456_789), (Side::No, MAX_BET)] {
        let expect = buy_out(m.y, m.n, side, a).unwrap().0;
        assert_eq!(s.client.quote(&mid(&s.env, 1), &side, &a), expect);
    }
    assert_eq!(s.client.price_bps(&mid(&s.env, 1)), price_bps(m.y, m.n));
}

#[test]
fn quote_unknown_market_fails() {
    let s = setup();
    let res = s.client.try_quote(&mid(&s.env, 9), &Side::Yes, &L);
    assert_eq!(res, Err(Ok(Error::NoMarket)));
}

#[test]
fn set_close_only_earlier() {
    let s = setup();
    let id = mid(&s.env, 1);
    s.client.create_market(&id, &(NOW + 3600), &L, &5000, &meta(&s.env));
    let later = s.client.try_set_close(&id, &(NOW + 7200));
    assert_eq!(later, Err(Ok(Error::CloseNotEarlier)));
    let same = s.client.try_set_close(&id, &(NOW + 3600));
    assert_eq!(same, Err(Ok(Error::CloseNotEarlier)));
    s.client.set_close(&id, &(NOW + 600));
    assert_eq!(s.client.market(&id).close_ts, NOW + 600);
}

#[test]
fn set_close_requires_house_auth() {
    let s = setup();
    let id = mid(&s.env, 1);
    s.client.create_market(&id, &(NOW + 3600), &L, &5000, &meta(&s.env));
    s.env.set_auths(&[]);
    assert!(s.client.try_set_close(&id, &(NOW + 600)).is_err());
}

#[test]
fn config_is_stored_by_constructor() {
    let s = setup();
    let c = s.client.config();
    assert_eq!((c.house, c.usdc, c.max_bet), (s.house, s.usdc, MAX_BET));
}
