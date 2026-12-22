import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { HIDDEN, Naira, Rules, Sheet, TxLink, localTime, toast, useBalanceHidden } from "../components";
import { Icon } from "../icons";
import { ApiError, api, type MarketCard, type Prepared, type Quote } from "../lib/api";
import { keys, useBalance, useConfig, useMe } from "../lib/data";
import { cents, formatUsd, parseAmount, percent } from "../lib/money";
import { UnsureError, settle, type Signed } from "../lib/settle";
import { signBet, signerFor } from "../lib/wallet";

type Phase = { kind: "form" } | { kind: "signing" } | { kind: "sending" } | { kind: "unsure"; signed: Signed; least: bigint; quoted: bigint } | { kind: "moved"; was: bigint; now: bigint } | { kind: "placed"; least: bigint; tx: string } | { kind: "done"; paid: bigint; quoted: bigint; tx: string };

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
  if (!problem && stake > perBet) problem = `The most you can put on one market is ${formatUsd(perBet)}.`;
  if (!problem && bal.data !== undefined && stake > bal.data) problem = `You have ${formatUsd(bal.data)}. Pick that or less.`;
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
    let signed: Signed;
    let least: bigint;
    try {
      const prepared = await api<Prepared>("/bets/prepare", { body: { marketId: m.id, side, amount: stake.toString() } });
      const signedAuth = await signBet(prepared, { account: me.data.user.accountAddress, markets: cfg.data.markets, token: cfg.data.token, side, amount: stake }, signerFor(me.data.user));
      signed = { signedAuth, invocation: prepared.invocation };
      least = BigInt(prepared.minShares);
    } catch (e) {
      if (e instanceof ApiError && e.extra.code === "odds_moved") return oddsMoved(e, frozen);
      setErr((e as Error)?.name === "NotAllowedError" ? "Cancelled on your device. Nothing was charged." : (e as Error).message);
      return setPhase({ kind: "form" });
    }
    await send(signed, least, frozen);
  };

  const oddsMoved = (e: ApiError, was: bigint) => {
    setPhase({ kind: "moved", was, now: BigInt(String(e.extra.newQuote)) });
    if (quote) setPriced({ key, q: { ...quote, shares: String(e.extra.newQuote) } });
  };

  /** Send a signed bet, or ask again about the same one: it can only ever be charged once. */
  const send = async (signed: Signed, least: bigint, frozen: bigint) => {
    if (!cfg.data) return;
    const explorer = cfg.data.explorer;
    setErr(null);
    setPhase({ kind: "sending" });
    // The sheet may be closed, or on another market, by the time it confirms.
    const here = () => showing.current === m.id;
    try {
      type BetReply = { id: string; hash: string | null; shares: string | null };
      const res = await settle<BetReply>("/bets/submit", signed, {
        check: (id) => `/bets/${id}`,
        done: (r) => r.shares !== null,
        // Stellar has it; the exact payout is locked when it confirms, a few seconds from now.
        onAccepted: (r) => here() && setPhase({ kind: "placed", least, tx: explorer + r.hash }),
      });
      await Promise.all([qc.invalidateQueries({ queryKey: keys.balance }), qc.invalidateQueries({ queryKey: keys.me }), qc.invalidateQueries({ queryKey: keys.ledger })]);
      if (m.circleId) qc.invalidateQueries({ queryKey: keys.markets(m.circleId) });
      if (here()) setPhase({ kind: "done", paid: BigInt(res.shares!), quoted: frozen, tx: explorer + res.hash });
    } catch (e) {
      if (e instanceof UnsureError) {
        if (here()) return setPhase({ kind: "unsure", signed, least, quoted: frozen });
        return toast("We couldn't confirm your last position yet. Check your ledger before trying again.");
      }
      if (!here()) return toast(`Your position didn't go through: ${(e as Error).message}`);
      if (e instanceof ApiError && e.extra.code === "odds_moved") return oddsMoved(e, frozen);
      setErr((e as Error).message);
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
            {phase.paid < phase.quoted && ` The price moved a little while it landed: quoted ${formatUsd(phase.quoted)}, filled at ${formatUsd(phase.paid)}.`}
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
          <h2 className="done-h">Position placed.</h2>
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
      ) : phase.kind === "unsure" ? (
        <div className="done" aria-live="polite">
          <div className="ok wait">
            <Icon name="info" size={26} />
          </div>
          <h2 className="done-h">Still checking.</h2>
          <p>We haven't heard back about your {formatUsd(stake)} position, so it may have gone in. Checking again can't charge you twice.</p>
          <button className="btn primary block" style={{ marginTop: 16 }} type="button" onClick={() => send(phase.signed, phase.least, phase.quoted)}>
            Check again
          </button>
          <button className="btn ghost block" style={{ marginTop: 8 }} type="button" onClick={onClose}>
            Close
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
                  Includes the {formatUsd(stake)} you put in · profit {formatUsd(payout - stake)}
                </small>
              )}
            </div>
            <div style={{ textAlign: "right" }}>
              <small>Locked when it confirms</small>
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
              The price moved while you confirmed. Your payout is now {formatUsd(phase.now)} (was {formatUsd(phase.was)}). Nothing was charged. Still want it?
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
          <button className="btn primary block" style={{ marginTop: 16 }} type="button" disabled={!!problem || payout === undefined || phase.kind === "signing" || phase.kind === "sending"} onClick={confirm}>
            <Icon name="auth" />
            {phase.kind === "sending" || (phase.kind === "signing" && me.data?.user.signerKind === "demo") ? "Confirming…" : phase.kind === "signing" ? "Confirm on your device…" : phase.kind === "moved" ? "Confirm at the new price" : "Confirm"}
          </button>
        </>
      )}
    </Sheet>
  );
}
