//! Binary fixed-product market maker. Pure integer maths in stroops (7 decimals).
//!
//! Reserves `y` (YES shares) and `n` (NO shares) keep `y * n` from shrinking.
//! Every division rounds toward the pool, so the pool never owes more than it holds.
//! Price of YES = n / (y + n). Each winning share redeems 1 unit of the token.

use crate::Side;

const BPS: i128 = 10_000;
const P_MIN: u32 = 1_000;
const P_MAX: u32 = 9_000;

/// Opening reserves for a market funded with `liquidity`, opening at `p0_bps`
/// (clamped to 10%..90%). The house mints `liquidity` YES and NO shares; the shares
/// not placed in the pool stay with the house as `leftover` on the returned side.
///
/// Returns `(y, n, leftover_side, leftover)`, or `None` on bad input or overflow.
pub fn open_reserves(liquidity: i128, p0_bps: u32) -> Option<(i128, i128, Side, i128)> {
    if liquidity <= 0 {
        return None;
    }
    let p = p0_bps.clamp(P_MIN, P_MAX) as i128;
    if p <= 5_000 {
        let n = liquidity.checked_mul(p)? / (BPS - p);
        Some((liquidity, n, Side::No, liquidity.checked_sub(n)?))
    } else {
        let y = liquidity.checked_mul(BPS - p)? / p;
        Some((y, liquidity, Side::Yes, liquidity.checked_sub(y)?))
    }
}

/// Buy `side` with `amount`: mint `amount` complete sets, put the other side into the
/// pool, and take out enough of `side` to restore the product (rounded up, toward the pool).
///
/// Returns `(shares_out, y', n')`, or `None` on bad input or overflow.
pub fn buy_out(y: i128, n: i128, side: Side, amount: i128) -> Option<(i128, i128, i128)> {
    if amount <= 0 || y <= 0 || n <= 0 {
        return None;
    }
    let k = y.checked_mul(n)?;
    match side {
        Side::Yes => {
            let n2 = n.checked_add(amount)?;
            let y2 = ceil_div(k, n2)?;
            let out = y.checked_add(amount)?.checked_sub(y2)?;
            Some((out, y2, n2))
        }
        Side::No => {
            let y2 = y.checked_add(amount)?;
            let n2 = ceil_div(k, y2)?;
            let out = n.checked_add(amount)?.checked_sub(n2)?;
            Some((out, y2, n2))
        }
    }
}

/// `(yes_bps, no_bps)`, always summing to 10_000; the rounding remainder goes to the larger side.
pub fn price_bps(y: i128, n: i128) -> (u32, u32) {
    let total = match y.checked_add(n) {
        Some(t) if t > 0 && y >= 0 && n >= 0 => t,
        _ => return (5_000, 5_000),
    };
    // Token amounts fit in i64, so n * 10_000 cannot overflow i128.
    let mut yes = n * BPS / total;
    let mut no = y * BPS / total;
    let rem = BPS - yes - no;
    if n >= y {
        yes += rem;
    } else {
        no += rem;
    }
    (yes as u32, no as u32)
}

/// Ceiling division for a non-negative numerator and a positive divisor.
fn ceil_div(a: i128, b: i128) -> Option<i128> {
    if a < 0 || b <= 0 {
        return None;
    }
    Some(a.checked_add(b - 1)? / b)
}
