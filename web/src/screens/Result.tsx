// "What happened to my money?" answered once per market, wherever you are in the app: you called it and
// were paid, you didn't and what it cost, or everyone was refunded.
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router";

import { HIDDEN, Sheet, TxLink, toast, useBalanceHidden } from "../components";
import { Icon } from "../icons";
import { ApiError, api, type MarketCard } from "../lib/api";
import { keys, useBalance, useMyBets } from "../lib/data";
import { formatSigned, formatUsd } from "../lib/money";
import { outcomeFor } from "../lib/outcome";

const SEEN = "banter.results-seen";
/** Older results are history (the ledger has them), not news. */
const FRESH_MS = 48 * 3_600_000;

const seen = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(SEEN) ?? "[]") as string[];
  } catch {
    return [];
  }
};

export function ResultSheet() {
  const mine = useMyBets();
  const bal = useBalance();
  const [hidden] = useBalanceHidden();
  const nav = useNavigate();
  const qc = useQueryClient();
  const [showing, setShowing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const list = mine.data ?? [];

  // Next unseen result, but never on top of something they're in the middle of (a bet, a withdrawal).
  useEffect(() => {
    if (showing) return;
    const next = () => list.find((m) => outcomeFor(m) && Date.now() - Date.parse(m.closeAt) < FRESH_MS && !seen().includes(m.id));
    if (!next()) return;
    const show = () => !document.querySelector(".sheet.on") && setShowing(next()?.id ?? null);
    show();
    const id = setInterval(show, 1_000);
    return () => clearInterval(id);
  }, [mine.data, showing]); // eslint-disable-line react-hooks/exhaustive-deps

  const m: MarketCard | undefined = list.find((x) => x.id === showing);
  const o = m && outcomeFor(m);
  const close = () => {
    if (showing) localStorage.setItem(SEEN, JSON.stringify([showing, ...seen()].slice(0, 300)));
    setShowing(null);
  };
  const again = async () => {
    setBusy(true);
    try {
      await api("/demo/replay", { body: {} });
      if (m?.circleId) {
        await qc.invalidateQueries({ queryKey: keys.markets(m.circleId) });
        nav(`/c/${m.circleId}`);
      }
      close();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "Couldn't start a replay. Try again.");
    } finally {
      setBusy(false);
    }
  };
  const money = (v: bigint) => (hidden ? HIDDEN : formatUsd(v));

  return (
    <Sheet open={!!o} onClose={close} labelledBy="result-title">
      {m && o && (
        <div className={`done result ${o.kind}`} aria-live="polite">
          <div className="ok">
            <Icon name={o.kind === "won" ? "trophy" : o.kind === "lost" ? "close" : "back"} size={26} />
          </div>
          <h2 id="result-title">{o.kind === "won" ? "You called it." : o.kind === "lost" ? "Not this time." : "You got your money back."}</h2>
          <b className="net">{hidden ? HIDDEN : o.kind === "refunded" ? formatUsd(o.staked) : formatSigned(o.net)}</b>
          <p>{m.question.replace(/^Historical replay: /, "")}</p>
          <div className="facts">
            <div>
              <span>{m.result?.score ? "Final score" : "Result"}</span>
              <b>{m.result?.score ?? (o.outcome === "void" ? "Void" : o.outcome.toUpperCase())}</b>
            </div>
            <div>
              <span>You backed</span>
              <b>{(["yes", "no"] as const).filter((s) => BigInt(m.mine[s].paidIn) > 0n).map((s) => `${s.toUpperCase()} with ${money(BigInt(m.mine[s].paidIn))}`).join(", ")}</b>
            </div>
            <div>
              <span>{o.kind === "refunded" ? "Refunded to you" : "Paid to you"}</span>
              <b>{o.got === 0n ? "$0.00" : m.result?.paid ? money(BigInt(m.result.paid.amount)) : `${money(o.got)}, on its way…`}</b>
            </div>
            {bal.data !== undefined && (o.got === 0n || m.result?.paid) && (
              <div>
                <span>Balance now</span>
                <b>{money(bal.data)}</b>
              </div>
            )}
          </div>
          {m.result?.paid && (
            <p style={{ marginTop: 10 }}>
              <TxLink href={m.result.paid.link} />
            </p>
          )}
          {m.replay && (
            <button className="btn primary block" style={{ marginTop: 16 }} type="button" onClick={again} disabled={busy}>
              {busy ? "Opening another…" : "Replay another match"}
            </button>
          )}
          <button className={`btn ${m.replay ? "ghost" : "primary"} block`} style={{ marginTop: m.replay ? 8 : 16 }} type="button" onClick={close}>
            Done
          </button>
        </div>
      )}
    </Sheet>
  );
}
