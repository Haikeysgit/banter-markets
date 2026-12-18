//! Solvency and rounding properties over random betting sequences (AC5).
//! Case count follows PROPTEST_CASES (CI runs 10_000; the default is 256).

use markets::{Markets, MarketsClient, Outcome, Side};
use proptest::prelude::*;
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    token, vec, Address, BytesN, Env, Vec as SVec,
};

const L: i128 = 1_000_000_000;
const MAX_BET: i128 = 5_000_000_000;
const NOW: u64 = 1_800_000_000;

struct World {
    env: Env,
    client: MarketsClient<'static>,
    house: Address,
    usdc: Address,
    users: std::vec::Vec<Address>,
    id: BytesN<32>,
}

fn world(p0: u32, liquidity: i128) -> World {
    let env = Env::default();
    env.mock_all_auths();
    env.cost_estimate().budget().reset_unlimited();
    env.ledger().set_timestamp(NOW);
    let admin = Address::generate(&env);
    let resolver = Address::generate(&env);
    let house = Address::generate(&env);
    let usdc = env.register_stellar_asset_contract_v2(admin.clone()).address();
    let sac = token::StellarAssetClient::new(&env, &usdc);
    sac.mint(&house, &liquidity);
    let cid = env.register(
        Markets,
        (admin, usdc.clone(), resolver, house.clone(), MAX_BET),
    );
    let client = MarketsClient::new(&env, &cid);
    let users: std::vec::Vec<Address> = (0..6).map(|_| Address::generate(&env)).collect();
    for u in &users {
        sac.mint(u, &(200 * MAX_BET));
    }
    let id = BytesN::from_array(&env, &[1; 32]);
    client.create_market(&id, &(NOW + 3600), &liquidity, &p0, &BytesN::from_array(&env, &[2; 32]));
    World { env, client, house, usdc, users, id }
}

fn balance(w: &World, who: &Address) -> i128 {
    token::Client::new(&w.env, &w.usdc).balance(who)
}

/// Every claim on the contract, summed: (YES shares, NO shares, paid_in), pool reserves included.
fn claims(w: &World) -> (i128, i128, i128) {
    let m = w.client.market(&w.id);
    let mut yes = m.y;
    let mut no = m.n;
    let mut paid = 0;
    for who in w.users.iter().chain(core::iter::once(&w.house)) {
        let (y, n, p) = w.client.position(&w.id, who);
        yes += y;
        no += n;
        paid += p;
    }
    (yes, no, paid)
}

fn bet() -> impl Strategy<Value = (usize, bool, i128)> {
    (0usize..6, any::<bool>(), 1i128..=MAX_BET)
}

fn outcome() -> impl Strategy<Value = Outcome> {
    prop_oneof![Just(Outcome::Yes), Just(Outcome::No), Just(Outcome::Void)]
}

proptest! {
    /// After every operation the contract holds exactly what every possible outcome owes:
    /// all YES claims, all NO claims and all refunds each equal its balance (AC5).
    #[test]
    fn solvency_never_breaks(
        p0 in 1000u32..=9000,
        liquidity in L..=50 * L,
        bets in prop::collection::vec(bet(), 1..25),
    ) {
        let w = world(p0, liquidity);
        let mut money_in = liquidity;
        for (u, yes, amount) in bets {
            let side = if yes { Side::Yes } else { Side::No };
            let shares = w.client.buy(&w.users[u], &w.id, &side, &amount, &0);
            prop_assert!(shares > 0);
            money_in += amount;
            let held = balance(&w, &w.client.address);
            let (y, n, paid) = claims(&w);
            prop_assert_eq!(held, money_in);
            prop_assert_eq!(y, held, "YES claims must equal collateral");
            prop_assert_eq!(n, held, "NO claims must equal collateral");
            prop_assert_eq!(paid, held, "refunds must equal collateral");
        }
    }

    /// Paying everyone after any outcome empties the market exactly: no shortfall, no dust.
    #[test]
    fn payout_sum_equals_collateral(
        p0 in 1000u32..=9000,
        liquidity in L..=50 * L,
        bets in prop::collection::vec(bet(), 0..20),
        result in outcome(),
    ) {
        let w = world(p0, liquidity);
        for (u, yes, amount) in bets {
            let side = if yes { Side::Yes } else { Side::No };
            w.client.buy(&w.users[u], &w.id, &side, &amount, &0);
        }
        w.env.ledger().set_timestamp(NOW + 3600);
        w.client.resolve(&w.id, &result, &BytesN::from_array(&w.env, &[3; 32]));
        let mut everyone: SVec<Address> = vec![&w.env, w.house.clone()];
        for u in &w.users { everyone.push_back(u.clone()); }
        w.client.payout(&w.id, &everyone);
        prop_assert_eq!(balance(&w, &w.client.address), 0);
        // Paying again moves nothing.
        w.client.payout(&w.id, &everyone);
        prop_assert_eq!(balance(&w, &w.client.address), 0);
    }

    /// More money never buys fewer shares.
    #[test]
    fn shares_monotonic_in_amount(
        p0 in 1000u32..=9000,
        a1 in 1i128..=MAX_BET,
        a2 in 1i128..=MAX_BET,
        yes in any::<bool>(),
    ) {
        let w = world(p0, 10 * L);
        let side = if yes { Side::Yes } else { Side::No };
        let (lo, hi) = if a1 <= a2 { (a1, a2) } else { (a2, a1) };
        prop_assert!(w.client.quote(&w.id, &side, &lo) <= w.client.quote(&w.id, &side, &hi));
    }

    /// Shares out never exceed the exact rational amount the formula gives.
    #[test]
    fn rounding_never_favors_user(
        p0 in 1000u32..=9000,
        a in 1i128..=MAX_BET,
        yes in any::<bool>(),
    ) {
        let w = world(p0, 10 * L);
        let m = w.client.market(&w.id);
        let side = if yes { Side::Yes } else { Side::No };
        let out = w.client.quote(&w.id, &side, &a);
        // Exact: out = r + a - r*o/(o+a), where r is the bought side's reserve and o the other.
        // Check out*(o+a) <= r*a + a*(o+a) without division.
        let (r, o) = if yes { (m.y, m.n) } else { (m.n, m.y) };
        prop_assert!(out * (o + a) <= r * a + a * (o + a));
        prop_assert!(out >= a, "a share never costs more than 1 at a 10-90% market");
    }
}
