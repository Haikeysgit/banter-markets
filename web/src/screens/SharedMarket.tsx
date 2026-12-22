import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";

import { Avatar, Logo, MarketCard, TxLink } from "../components";
import { ApiError, api, type MarketCard as Card } from "../lib/api";
import { useMe } from "../lib/data";
import { formatUsd } from "../lib/money";
import { BetSheet } from "./BetSheet";

type Shared = {
  market: Omit<Card, "mine">;
  receipt?: { outcome: "yes" | "no" | "void"; resolveTx: string | null; winners: { handle: string; paid: string; stake: string; tx: string }[] };
};

/**
 * A shared market (spec D14): anyone with the link sees the live card or, after the match, the
 * receipt. Betting signs you up first; you never join the circle or see its chat.
 */
export function SharedMarket() {
  const { shareId = "" } = useParams();
  const me = useMe();
  const nav = useNavigate();
  const [bet, setBet] = useState<{ market: Card; side: "yes" | "no" } | null>(null);
  const q = useQuery({ queryKey: ["shared", shareId], queryFn: () => api<Shared>(`/shared/${shareId}`), refetchInterval: 15_000 });

  if (q.error instanceof ApiError && q.error.status === 404) {
    return (
      <div className="err-page">
        <b>This link isn't shared any more.</b>
        <p className="muted">
          <Link to="/">Go to Banter Markets</Link>
        </p>
      </div>
    );
  }
  const s = q.data;
  const onBet = async (side: "yes" | "no") => {
    if (!me.data) return nav(`/start?next=${encodeURIComponent(`/m/${shareId}`)}`);
    // Signed in: load the market with your own position, then the bet sheet.
    const { market } = await api<{ market: Card }>(`/markets/${s!.market.id}`);
    setBet({ market, side });
  };

  return (
    <section className="screen on" data-screen="shared">
      <div className="land" style={{ maxWidth: 560 }}>
        <div className="nav">
          <Link className="wordmark" to="/">
            <Logo />
            Banter Markets
          </Link>
          {!me.data && (
            <Link className="btn ghost" style={{ height: 40, padding: "0 14px", fontSize: 14 }} to={`/start?mode=signin&next=${encodeURIComponent(`/m/${shareId}`)}`}>
              Log in
            </Link>
          )}
        </div>
        {!s ? (
          <p className="muted" style={{ marginTop: 24 }}>
            Loading…
          </p>
        ) : s.receipt ? (
          <div className="card receipt" style={{ marginTop: 20 }}>
            <span className="stamp">{s.receipt.outcome === "void" ? "Voided, everyone refunded" : `Settled ${s.receipt.outcome.toUpperCase()}`}</span>
            <div className="big-q">{s.market.question}</div>
            {s.market.match && <p className="muted" style={{ fontSize: 13 }}>{`${s.market.match.home} v ${s.market.match.away} · ${s.market.match.league}`}</p>}
            {!s.market.match && s.market.season && <p className="muted" style={{ fontSize: 13 }}>{`${s.market.season.league} ${s.market.season.label}`}</p>}
            {s.receipt.winners.length > 0 && <div className="h2" style={{ marginTop: 16 }}>Called it</div>}
            {s.receipt.winners.map((w) => (
              <div className="called" key={w.handle}>
                <Avatar handle={w.handle} />
                <span className="grow">
                  <b>@{w.handle}</b>
                  <br />
                  <span className="muted" style={{ fontSize: 12.5 }}>
                    Put in {formatUsd(BigInt(w.stake))}
                  </span>
                </span>
                <span style={{ textAlign: "right" }}>
                  <b className="amt-in">Paid {formatUsd(BigInt(w.paid))}</b>
                  <br />
                  <span className="muted" style={{ fontSize: 12 }}>
                    profit {formatUsd(BigInt(w.paid) - BigInt(w.stake))}
                  </span>
                  <br />
                  <TxLink href={w.tx} label="payout tx" />
                </span>
              </div>
            ))}
            {s.receipt.resolveTx && (
              <p className="muted" style={{ fontSize: 12.5, marginTop: 12 }}>
                <TxLink href={s.receipt.resolveTx} label="Result recorded on Stellar" />
              </p>
            )}
          </div>
        ) : (
          <div style={{ marginTop: 20 }}>
            <MarketCard m={{ ...s.market, mine: { yes: { paidIn: "0", payout: "0" }, no: { paidIn: "0", payout: "0" } } }} onBet={onBet} />
            {s.market.whoIsIn.length > 0 && (
              <p className="muted" style={{ fontSize: 12.5, marginTop: 10 }}>
                In: {s.market.whoIsIn.map((w) => `@${w.handle} ${w.side.toUpperCase()} ${formatUsd(BigInt(w.amount))}`).join(" · ")}
              </p>
            )}
            {!me.data && (
              <p className="muted" style={{ fontSize: 13, marginTop: 12 }}>
                Pick a side to join in: sign up takes one tap with your phone, and you get $1,000 of free test dollars.
              </p>
            )}
          </div>
        )}
        <p className="fine">Testnet only. Everything uses free test dollars, never real money.</p>
      </div>
      <BetSheet bet={bet} onClose={() => setBet(null)} />
    </section>
  );
}
