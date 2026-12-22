import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { HIDDEN, Naira, Rules, Sheet, TxLink, localTime, toast, useBalanceHidden } from "../components";
import { Icon } from "../icons";
import { ApiError, api, type MarketCard, type Prepared, type Quote } from "../lib/api";
import { keys, useBalance, useConfig, useMe } from "../lib/data";
import { cents, formatUsd, parseAmount, percent } from "../lib/money";
import { signBet, signerFor } from "../lib/wallet";

type Phase = { kind: "form" } | { kind: "signing" } | { kind: "moved"; was: bigint; now: bigint } | { kind: "placed"; least: bigint; tx: string } | { kind: "done"; paid: bigint; quoted: bigint; tx: string };

/** Place a bet: the payout is quoted live, frozen on Confirm, and locked when the bet lands. */
export function BetSheet({ bet, onClose }: { bet: { market: MarketCard; side: "yes" | "no" } | null; onClose: () => void }) {
  const me = useMe();
  const bal = useBalance();
  const cfg = useConfig();
  const qc = useQueryClient();
  const [hidden] = useBalanceHidden();
  const [side, setSide] = useState<"yes" | "no">("yes");
  const [amount, setAmount] = useState("10");
  const [priced, setPriced] = useState<{ key: string; q: Quote } | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "form" });
  const [err, setErr] = useState<string | null>(null);

  const showing = useRef<string | null>(null);
  useEffect(() => {
    showing.current = bet?.market.id ?? null;
    if (!bet) return;
    setSide(bet.side);
    setAmount("10");
    setPhase({ kind: "form" });
    setErr(null);
  }, [bet]);

  const m = bet?.market;
  const parsed = parseAmount(amount);
  const stake = "stroops" in parsed ? parsed.stroops : 0n;
  const perBet = me.data ? BigInt(me.data.user.perBetLimit) : 0n;
  const left = me.data ? BigInt(me.data.leftToday) : 0n;
  let problem: string | null = "error" in parsed ? parsed.error : null;
  if (!problem && stake > perBet) problem = `The most you can bet on one market is ${formatUsd(perBet)}.`;
  if (!problem && bal.data !== undefined && stake > bal.data) problem = `You have ${formatUsd(bal.data)}. Bet that or less.`;
  if (!problem && stake > left) problem = `That would pass your daily limit. ${formatUsd(left)} left today.`;

  // A price only counts for the exact market, side and amount it was asked for: never show, or
  // confirm on, the last one while the next is on its way.
  const key = `${m?.id}|${side}|${stake}`;
  const quote = priced?.key === key ? priced.q : null;

  // Live quote, refreshed as the amount or side changes.
  useEffect(() => {
    if (!m || problem || phase.kind !== "form") return;
    let off = false;
    const t = setTimeout(async () => {
      try {
        const q = await api<Quote>(`/markets/${m.id}/quote?side=${side}&amount=${stake}`);
        if (!off) setPriced({ key, q });
      } catch {
        if (!off) setPriced(null);
      }
    }, 250);
    return () => {
      off = true;
      clearTimeout(t);
    };
  }, [m?.id, side, stake, problem, phase.kind]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!m) return <Sheet open={false} onClose={onClose} labelledBy="sheet-q">{null}</Sheet>;

  const payout = quote ? BigInt(quote.shares) : undefined;
  const risky = bal.data !== undefined && stake * 2n > bal.data;

  const confirm = async () => {
    if (!me.data || !cfg.data || payout === undefined) return;
    const frozen = payout; // the quote freezes on Confirm
    setErr(null);
    setPhase({ kind: "signing" });
    // Once the bet is sent, the sheet may be closed or on another market when it confirms.
    let sent = false;
    const here = () => showing.current === m.id;
    try {
      const prepared = await api<Prepared>("/bets/prepare", { body: { marketId: m.id, side, amount: stake.toString() } });
      const signedAuth = await signBet(prepared, { account: me.data.user.accountAddress, markets: cfg.data.markets, token: cfg.data.token, side, amount: stake }, signerFor(me.data.user));
      const first = await api<{ id: string; hash: string; shares: string | null }>("/bets/submit", { body: { marketId: m.id, signedAuth, invocation: prepared.invocation } });
      let shares = first.shares;
      if (shares === null) {
        // Stellar has it; the exact payout is locked when it confirms, a few seconds from now.
        sent = true;
        setPhase({ kind: "placed", least: BigInt(prepared.minShares), tx: cfg.data.explorer + first.hash });
        shares = (await api<{ shares: string }>(`/bets/${first.id}`)).shares;
      }
      const res = { hash: first.hash, shares };
      await Promise.all([qc.invalidateQueries({ queryKey: keys.balance }), qc.invalidateQueries({ queryKey: keys.me }), qc.invalidateQueries({ queryKey: keys.ledger })]);
      if (m.circleId) qc.invalidateQueries({ queryKey: keys.markets(m.circleId) });
      if (here()) setPhase({ kind: "done", paid: BigInt(res.shares), quoted: frozen, tx: cfg.data.explorer + res.hash });
    } catch (e) {
      if (sent && !here()) return toast(`Your bet didn't go through: ${(e as Error).message}`);
      if (e instanceof ApiError && e.extra.code === "odds_moved") {
        setPhase({ kind: "moved", was: frozen, now: BigInt(String(e.extra.newQuote)) });
        if (quote) setPriced({ key, q: { ...quote, shares: String(e.extra.newQuote) } });
        return;
      }
      const name = (e as Error)?.name;
      setErr(name === "NotAllowedError" ? "Cancelled on your device. Nothing was charged." : (e as Error).message);
      setPhase({ kind: "form" });
    }
  };

  const tone = side === "yes" ? "y" : "n";
  return (
    <Sheet open={!!bet} onClose={onClose} labelledBy="sheet-q">
      {phase.kind === "done" ? (
        <div className="done">
          <div className="ok">
            <Icon name="check" size={26} />
          </div>
          <h2 className="done-h">You're in.</h2>
          <p>
            Payout locked: {formatUsd(phase.paid)} if {side.toUpperCase()}.
            {phase.paid < phase.quoted && ` The odds moved a little while it landed: quoted ${formatUsd(phase.quoted)}, filled at ${formatUsd(phase.paid)}.`}
          </p>
          <p style={{ marginTop: 8 }}>
            <TxLink href={phase.tx} />
          </p>
          <button className="btn ghost block" style={{ marginTop: 16 }} type="button" onClick={onClose}>
            Back to chat
          </button>
        </div>
      ) : phase.kind === "placed" ? (
        <div className="done" aria-live="polite">
          <div className="ok">
            <Icon name="check" size={26} />
          </div>
          <h2 className="done-h">Bet placed.</h2>
          <p>
            Pays at least {formatUsd(phase.least)} if {side.toUpperCase()}. Locking your exact payout on Stellar, a few seconds…
          </p>
          <p style={{ marginTop: 8 }}>
            <TxLink href={phase.tx} />
          </p>
          <button className="btn ghost block" style={{ marginTop: 16 }} type="button" onClick={onClose}>
            Back to chat
          </button>
        </div>
      ) : (
        <>
          <div className="mk-q" id="sheet-q" style={{ fontSize: 18, marginTop: 0 }}>
            {m.question}
          </div>
          <div className="mk-sub">Closes {localTime(m.closeAt)}</div>
          <div className="seg" role="radiogroup" aria-label="Side">
            <button type="button" className={`y${side === "yes" ? " on" : ""}`} role="radio" aria-checked={side === "yes"} onClick={() => setSide("yes")}>
              Yes {cents(quote?.yesBps ?? m.yesBps)}
            </button>
            <button type="button" className={`n${side === "no" ? " on" : ""}`} role="radio" aria-checked={side === "no"} onClick={() => setSide("no")}>
              No {cents(quote?.noBps ?? 10_000 - m.yesBps)}
            </button>
          </div>
          <label className="amt">
            <span>$</span>
            <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="Amount in dollars" disabled={phase.kind !== "form"} />
          </label>
          {problem && <p className="err">{problem}</p>}
          <div className="quick">
            {["10", "50", "100"].map((d) => (
              <button key={d} type="button" onClick={() => setAmount(d)}>
                ${d}
              </button>
            ))}
            <button type="button" onClick={() => setAmount(String(perBet / 10_000_000n))}>
              {formatUsd(perBet).replace(".00", "")} max
            </button>
          </div>
          <div className={`win ${tone}`}>
            <div>
              <small>Payout if {side.toUpperCase()}</small>
              <b>{payout !== undefined && !problem ? formatUsd(payout) : "…"}</b>
              {payout !== undefined && !problem && (
                <small>
                  Includes your {formatUsd(stake)} stake · profit {formatUsd(payout - stake)}
                </small>
              )}
            </div>
            <div style={{ textAlign: "right" }}>
              <small>Locked when your bet confirms</small>
              {payout !== undefined && !problem && <Naira stroops={payout} />}
            </div>
          </div>
          <p className="muted" style={{ fontSize: 12.5, marginTop: 8 }}>
            {payout !== undefined && !problem ? `At least ${formatUsd((payout * 95n) / 100n)}, or we ask you first.` : ""}
          </p>
          <Rules text={m.ruleText} label="How it settles" />
          <div className="facts">
            <div>
              <span>Chance now</span>
              <b>YES {percent(quote?.yesBps ?? m.yesBps)}</b>
            </div>
            <div>
              <span>Network fee</span>
              <b>Paid by Banter</b>
            </div>
            <div>
              <span>Balance after</span>
              <b>{hidden ? HIDDEN : bal.data !== undefined ? formatUsd(bal.data - stake > 0n ? bal.data - stake : 0n) : "…"}</b>
            </div>
          </div>
          {phase.kind === "moved" && (
            <div className="moved">
              Odds moved while you confirmed. Your payout is now {formatUsd(phase.now)} (was {formatUsd(phase.was)}). Nothing was charged. Still bet?
            </div>
          )}
          {risky && !problem && (
            <div className="warn">
              <Icon name="info" size={16} />
              <span>That's more than half your balance on one market. Happy to go ahead?</span>
            </div>
          )}
          {err && (
            <p className="err" role="alert">
              {err}
            </p>
          )}
          <button className="btn primary block" style={{ marginTop: 16 }} type="button" disabled={!!problem || payout === undefined || phase.kind === "signing"} onClick={confirm}>
            <Icon name="auth" />
            {phase.kind === "signing" ? (me.data?.user.signerKind === "demo" ? "Placing your bet…" : "Confirm on your device…") : phase.kind === "moved" ? "Bet at the new price" : "Confirm bet"}
          </button>
        </>
      )}
    </Sheet>
  );
}
