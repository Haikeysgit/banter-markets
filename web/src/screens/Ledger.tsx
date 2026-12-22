import { useState } from "react";
import { Link } from "react-router";

import { HIDDEN, localTime, useBalanceHidden } from "../components";
import { Icon } from "../icons";
import type { LedgerRow } from "../lib/api";
import { useBalance, useLedger } from "../lib/data";
import { formatSigned, formatUsd } from "../lib/money";

const FILTERS: { key: "all" | LedgerRow["kind"]; label: string }[] = [
  { key: "all", label: "All" },
  { key: "bet", label: "Positions" },
  { key: "payout", label: "Payouts" },
  { key: "refund", label: "Refunds" },
  { key: "withdrawal", label: "Withdrawals" },
  { key: "faucet", label: "Top-ups" },
];
const LABEL: Record<LedgerRow["kind"], string> = { bet: "Position", payout: "Payout", refund: "Refund", withdrawal: "Withdrawal", faucet: "Free test dollars" };

const STATE: Record<NonNullable<LedgerRow["state"]>, string> = { open: "Open", won: "Won", lost: "Lost", refunded: "Refunded" };

/** The sum of a user's ledger rows: what their balance should be (review requirement 1). */
export const ledgerTotal = (rows: LedgerRow[]) => rows.reduce((s, r) => s + BigInt(r.amount), 0n);

/** Every money move with its Stellar proof, newest first. */
export function Ledger() {
  const rows = useLedger();
  const bal = useBalance();
  const [hidden] = useBalanceHidden();
  const [f, setF] = useState<(typeof FILTERS)[number]["key"]>("all");
  const shown = (rows.data ?? []).filter((r) => f === "all" || r.kind === f);
  const total = rows.data ? ledgerTotal(rows.data) : undefined;
  // Received deposits from outside wallets aren't ledger rows, so a mismatch is explained, not hidden.
  const differs = total !== undefined && bal.data !== undefined && total !== bal.data && (rows.data?.length ?? 0) < 50;
  return (
    <section className="screen on" data-screen="ledger">
      <div className="bar">
        <Link className="icon-btn" to="/home" aria-label="Back">
          <Icon name="back" />
        </Link>
        <div className="grow">
          <h1>Ledger</h1>
          <p>Every move, with its Stellar proof</p>
        </div>
      </div>
      <div className="filters" role="tablist">
        {FILTERS.map((x) => (
          <button key={x.key} type="button" role="tab" aria-selected={f === x.key} className={f === x.key ? "on" : ""} onClick={() => setF(x.key)}>
            {x.label}
          </button>
        ))}
      </div>
      <div className="pad">
        {rows.isLoading ? (
          <p className="muted">Loading…</p>
        ) : shown.length ? (
          <div className="card list">
            {shown.map((r, i) => {
              const into = BigInt(r.amount) > 0n;
              return (
                <a className="li" key={`${r.tx}-${i}`} href={r.link} target="_blank" rel="noopener noreferrer">
                  <span className="crest" style={{ background: into ? "var(--yes-soft)" : "var(--sunk)", color: into ? "var(--yes)" : "var(--mute)", fontSize: 10 }}>
                    {LABEL[r.kind].slice(0, 3).toUpperCase()}
                  </span>
                  <span className="grow">
                    <b>
                      {LABEL[r.kind]}
                      {r.state && <em className={`st ${r.state}`}>{STATE[r.state]}</em>}
                    </b>
                    <p>{r.detail}</p>
                  </span>
                  <span style={{ textAlign: "right" }}>
                    <b className={into ? "amt-in" : "amt-out"}>{hidden ? HIDDEN : formatSigned(BigInt(r.amount))}</b>
                    <br />
                    <span className="tx">
                      {r.tx.slice(0, 4)}…{r.tx.slice(-4)} <Icon name="ext" />
                    </span>
                    <br />
                    <span className="muted" style={{ fontSize: 11 }}>
                      {localTime(r.at)}
                    </span>
                  </span>
                </a>
              );
            })}
          </div>
        ) : (
          <div className="card empty">
            <b>Nothing here yet</b>
            <p>Positions, payouts and top-ups show here with their Stellar links.</p>
          </div>
        )}
        {differs && !hidden && (
          <p className="muted" style={{ fontSize: 12.5, marginTop: 12 }}>
            Ledger total {formatUsd(total!)}; balance {formatUsd(bal.data!)}. Money sent in from other wallets, and positions still settling, show up in the balance first.
          </p>
        )}
      </div>
    </section>
  );
}
