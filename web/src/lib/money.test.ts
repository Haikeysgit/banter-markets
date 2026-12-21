import { describe, expect, it } from "vitest";

import { formatNgn, formatRate, formatUsd, parseAmount, profit } from "./money";

const USD = 10_000_000n; // stroops per dollar

describe("money", () => {
  it("formatUsd_cuts_to_cents_never_overstating", () => {
    expect(formatUsd(12n * USD + 5_000_000n)).toBe("$12.50");
    expect(formatUsd(199_009_900n)).toBe("$19.90"); // $19.90099 pays: shown as $19.90, never $19.91
    expect(formatUsd(11_845_000_000n)).toBe("$1,184.50");
    expect(formatUsd(0n)).toBe("$0.00");
    expect(formatUsd(-10n * USD)).toBe("−$10.00"); // a real minus sign for losses
  });

  it("formatNgn_hidden_when_rate_missing", () => {
    expect(formatNgn(11_845_000_000n, { ngnPerUsd: 1505 })).toBe("≈ ₦1,782,672");
    expect(formatNgn(11_845_000_000n, { hidden: true })).toBeUndefined();
    expect(formatNgn(11_845_000_000n, undefined)).toBeUndefined();
  });

  it("rate_shows_whole_naira_per_dollar", () => {
    expect(formatRate({ ngnPerUsd: 1505.2 })).toBe("₦1,505/$");
    expect(formatRate({ hidden: true })).toBeUndefined();
  });

  it("amount_input_rejects_malformed", () => {
    for (const bad of ["1,000", "10abc", "-5", "10.555", "0", "", " ", "0.00", ".5", "1e3", "$10"]) {
      expect(parseAmount(bad), bad).toMatchObject({ error: expect.any(String) });
    }
    expect(parseAmount("12.5")).toEqual({ stroops: 125_000_000n });
    expect(parseAmount("12.50")).toEqual({ stroops: 125_000_000n });
    expect(parseAmount("500")).toEqual({ stroops: 500n * USD });
    expect(parseAmount("10.555")).toEqual({ error: "Use dollars and cents, like 12.50." });
  });

  it("profit_is_payout_minus_stake", () => {
    expect(profit(2632n * USD / 100n, 10n * USD)).toBe(1632n * USD / 100n);
  });
});
