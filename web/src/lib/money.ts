// Money as the app shows it (web/DESIGN.md, "Money and limits"). Amounts travel as stroops
// (7 decimals) in bigint; display cuts to cents so money is never overstated.

export const STROOPS_PER_USD = 10_000_000n;
const CENT = STROOPS_PER_USD / 100n;

export type Fx = { ngnPerUsd: number } | { hidden: true };

/** "$1,184.50"; losses use a real minus sign ("−$10.00"). */
export function formatUsd(stroops: bigint): string {
  const neg = stroops < 0n;
  const cents = (neg ? -stroops : stroops) / CENT;
  const whole = (cents / 100n).toLocaleString("en-US");
  return `${neg ? "−" : ""}$${whole}.${String(cents % 100n).padStart(2, "0")}`;
}

/** "+$20.70" / "−$10.00" for ledger rows. */
export function formatSigned(stroops: bigint): string {
  return stroops > 0n ? `+${formatUsd(stroops)}` : formatUsd(stroops);
}

const hasRate = (fx: Fx | undefined): fx is { ngnPerUsd: number } => !!fx && "ngnPerUsd" in fx && fx.ngnPerUsd > 0;

/** "≈ ₦1,782,672", or undefined when the rate is missing or stale (never shown stale). */
export function formatNgn(stroops: bigint, fx: Fx | undefined): string | undefined {
  if (!hasRate(fx)) return undefined;
  const naira = Math.floor((Number(stroops) / Number(STROOPS_PER_USD)) * fx.ngnPerUsd);
  return `≈ ₦${naira.toLocaleString("en-US")}`;
}

/** "₦1,505/$" after the naira line. */
export function formatRate(fx: Fx | undefined): string | undefined {
  return hasRate(fx) ? `₦${Math.round(fx.ngnPerUsd).toLocaleString("en-US")}/$` : undefined;
}

/** Odds as cents: 6200 bps is "62¢". */
export const cents = (bps: number) => `${Math.round(bps / 100)}¢`;
export const percent = (bps: number) => `${Math.round(bps / 100)}%`;

export const profit = (payout: bigint, stake: bigint) => payout - stake;

const AMOUNT = /^\d+(\.\d{1,2})?$/;

/**
 * Parse what the user typed. Only plain dollars and cents: "1,000", "10abc", "-5", "10.555" and
 * zero are errors shown inline, never silently fixed.
 */
export function parseAmount(raw: string): { stroops: bigint } | { error: string } {
  const t = raw.trim();
  if (!t) return { error: "Enter an amount." };
  if (/^\d+\.\d{3,}$/.test(t)) return { error: "Use dollars and cents, like 12.50." };
  if (!AMOUNT.test(t)) return { error: "Numbers only, like 12.50." };
  const [whole, frac = ""] = t.split(".");
  const stroops = BigInt(whole) * STROOPS_PER_USD + BigInt((frac + "00").slice(0, 2)) * CENT;
  if (stroops === 0n) return { error: "Enter more than $0." };
  return { stroops };
}

/** The amount as a dollars string the input can show ("12.50"). */
export function toInput(stroops: bigint): string {
  const cents = stroops / CENT;
  return `${cents / 100n}.${String(cents % 100n).padStart(2, "0")}`;
}
