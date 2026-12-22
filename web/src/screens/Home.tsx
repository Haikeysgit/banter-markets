import { useState } from "react";
import { Link } from "react-router";

import { Avatar, CircleCrest, HIDDEN, Logo, MarketCard, Naira, useBalanceHidden } from "../components";
import { Icon } from "../icons";
import { useInstall } from "../lib/install";
import type { MarketCard as Card } from "../lib/api";
import { useBalance, useCircles, useMatchday, useMe, useMyBets } from "../lib/data";
import { BetSheet } from "./BetSheet";
import { formatUsd } from "../lib/money";
import { homePicks } from "../lib/picks";
import { MoneySheet, type MoneyPane } from "./Money";

/** The dark balance card. The eye hides every balance figure on this device (like OPay). */
export function BalanceCard({ onMoney }: { onMoney: (p: MoneyPane) => void }) {
  const bal = useBalance();
  const [hidden, setHidden] = useBalanceHidden();
  return (
    <div className="card bal">
      <div className="bal-top">
        <div>
          <small>
            Balance (test USD)
            <button className="eye" type="button" aria-label={hidden ? "Show balance" : "Hide balance"} aria-pressed={hidden} onClick={() => setHidden(!hidden)}>
              <Icon name={hidden ? "eyeoff" : "eye"} size={16} />
            </button>
          </small>
          <b className="bal-val">{hidden ? HIDDEN : bal.data !== undefined ? formatUsd(bal.data) : "…"}</b>
          {!hidden && bal.data !== undefined && <Naira stroops={bal.data} className="ngn bal-ngn-line" />}
        </div>
        <Link className="bal-link" to="/ledger">
          Ledger
          <Icon name="chev" size={14} />
        </Link>
      </div>
      <div className="bal-acts">
        <button type="button" onClick={() => onMoney("add")}>
          <span>
            <Icon name="plus" />
          </span>
          Add money
        </button>
        <button type="button" onClick={() => onMoney("withdraw")}>
          <span>
            <Icon name="up" />
          </span>
          Withdraw
        </button>
        <button type="button" onClick={() => onMoney("receive")}>
          <span>
            <Icon name="down" />
          </span>
          Receive
        </button>
      </div>
    </div>
  );
}

function greeting(d = new Date()) {
  const h = d.getHours();
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

/**
 * Phones only, once: how to keep Banter on the home screen. Passkey accounts only, because an iPhone
 * gives the home-screen app its own storage and a demo wallet's key would stay behind in the browser.
 */
function InstallCard() {
  const me = useMe();
  const install = useInstall();
  if (!install || me.data?.user.signerKind !== "passkey") return null;
  return (
    <div className="card install">
      <Logo />
      <span className="grow">
        <b>Keep Banter on your home screen</b>
        <p>
          {install.kind === "prompt" && "It opens like an app, one tap from your chats."}
          {install.kind === "iphone" && (
            <>
              Tap <Icon name="share-ios" size={15} aria-label="Share" /> Share, then <strong>Add to Home Screen</strong>. Sign in once more there with your passkey.
            </>
          )}
          {install.kind === "menu" && (
            <>
              Open your browser's menu, then tap <strong>Add to Home screen</strong>.
            </>
          )}
        </p>
        {install.kind === "prompt" && (
          <button className="btn primary" type="button" onClick={() => void install.install()}>
            Install
          </button>
        )}
      </span>
      <button className="icon-btn" type="button" aria-label="Not now" onClick={install.dismiss}>
        <Icon name="close" size={18} />
      </button>
    </div>
  );
}

export function Home() {
  const me = useMe();
  const circles = useCircles();
  const [money, setMoney] = useState<MoneyPane | null>(null);
  const [bet, setBet] = useState<{ market: Card; side: "yes" | "no" } | null>(null);
  const myBets = useMyBets();
  const matchday = useMatchday();
  const openBets = (myBets.data ?? []).filter((m) => m.status === "open");
  const handle = me.data?.user.handle ?? "";
  return (
    <section className="screen on" data-screen="home">
      <div className="pad">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div className="hello">
            {greeting()},{" "}
            <span>@{handle}</span>
          </div>
          <Link to="/profile" style={{ textDecoration: "none" }} aria-label="Profile">
            <Avatar handle={handle} size={40} />
          </Link>
        </div>
        <BalanceCard onMoney={setMoney} />

        <div className="h2">
          Your circles <Link to="/circles">See all</Link>
        </div>
        {circles.data?.length ? (
          <div className="card list">
            {circles.data.slice(0, 3).map((c) => (
              <Link className="li" key={c.id} to={`/c/${c.id}`}>
                <CircleCrest name={c.name} />
                <span className="grow">
                  <b>{c.name}</b>
                  <p>{c.lastMessage ? `${c.lastMessage.author ? c.lastMessage.author.handle : "BanterAI"}: ${c.lastMessage.body}` : "No messages yet"}</p>
                </span>
                {c.liveMarkets > 0 && <span className="pill">{c.liveMarkets} live</span>}
              </Link>
            ))}
          </div>
        ) : (
          <div className="card invite">
            <span className="crest" style={{ background: "var(--brand-soft)", color: "var(--brand)" }}>
              <Icon name="users" />
            </span>
            <span className="grow">
              <b style={{ fontSize: 14.5 }}>Start a circle with your football friends</b>
              <br />
              <span className="muted" style={{ fontSize: 12.5 }}>
                Markets are better with someone to prove wrong.
              </span>
            </span>
            <Link className="btn primary" style={{ height: 38, padding: "0 14px", fontSize: 13 }} to="/circles?new=1">
              New circle
            </Link>
          </div>
        )}
        <InstallCard />
        {openBets.length > 0 && (
          <>
            <div className="h2">
              Your positions <Link to="/ledger">Ledger</Link>
            </div>
            <div className="stack">
              {openBets.slice(0, 3).map((m) => (
                <MarketCard key={m.id} m={m} onBet={(side) => setBet({ market: m, side })} />
              ))}
            </div>
          </>
        )}
        {(matchday.data?.length ?? 0) > 0 && (
          <>
            <div className="h2">
              On Matchday <Link to="/matchday">All markets</Link>
            </div>
            <div className="stack">
              {homePicks(matchday.data!).map((m) => (
                <MarketCard key={m.id} m={m} onBet={(side) => setBet({ market: m, side })} />
              ))}
            </div>
          </>
        )}
      </div>
      <MoneySheet pane={money} onClose={() => setMoney(null)} onPane={setMoney} />
      <BetSheet bet={bet} onClose={() => setBet(null)} />
    </section>
  );
}
