import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate } from "react-router";

import { Avatar, Sheet, copy, shortAddr } from "../components";
import { Icon } from "../icons";
import { useMe } from "../lib/data";
import { formatUsd } from "../lib/money";
import { logOut } from "../lib/wallet";

export function Profile() {
  const me = useMe();
  const qc = useQueryClient();
  const nav = useNavigate();
  const [bye, setBye] = useState(false);
  const [busy, setBusy] = useState(false);
  const u = me.data?.user;
  if (!u) return null;
  const leave = async () => {
    setBusy(true);
    await logOut().catch(() => {});
    qc.clear();
    nav("/", { replace: true });
  };
  return (
    <section className="screen on" data-screen="profile">
      <div className="bar">
        <div className="grow">
          <h1>Profile</h1>
        </div>
      </div>
      <div className="pad">
        <div className="card me-card">
          <Avatar handle={u.handle} />
          <div>
            <b style={{ fontSize: 18 }}>@{u.handle}</b>
            <div className="addr">
              {shortAddr(u.accountAddress)}
              <button type="button" aria-label="Copy account address" onClick={() => copy(u.accountAddress, "Address")}>
                <Icon name="copy" size={14} />
              </button>
            </div>
            <div className="muted" style={{ fontSize: 12.5 }}>
              Smart account on Stellar testnet {u.signerKind === "demo" && <span className="tag demo">Demo wallet</span>}
            </div>
          </div>
        </div>

        <div className="h2">Safety</div>
        <div className="card list">
          <div className="set">
            <Icon name="shield" />
            <span className="grow">
              <b>Limits</b>
              <p>
                {formatUsd(BigInt(u.perBetLimit))} per bet · {formatUsd(BigInt(u.dailyLimit))} per day. {me.data && `${formatUsd(BigInt(me.data.leftToday))} left today.`}
              </p>
            </span>
          </div>
          <div className="set">
            <Icon name="auth" />
            <span className="grow">
              <b>{u.signerKind === "passkey" ? "Passkey" : "Demo wallet"}</b>
              <p>{u.signerKind === "passkey" ? "Your device's passkey signs every bet." : "A key kept in this browser signs every bet. It doesn't move to other devices."}</p>
            </span>
          </div>
          <Link className="set li" to="/ledger" style={{ padding: 14 }}>
            <Icon name="list" />
            <span className="grow">
              <b>Ledger</b>
              <p>Bets, payouts and refunds with Stellar links</p>
            </span>
            <Icon name="chev" />
          </Link>
        </div>
        <button className="btn ghost block logout" type="button" style={{ marginTop: 18 }} onClick={() => setBye(true)}>
          <Icon name="out" />
          Log out
        </button>
        <p className="muted" style={{ fontSize: 12.5, marginTop: 8, textAlign: "center" }}>
          Your account and money stay on Stellar. Sign back in any time with your passkey.
        </p>
      </div>
      <Sheet open={bye} onClose={() => setBye(false)} labelledBy="bye-title">
        <div className="mk-q" id="bye-title" style={{ fontSize: 20, marginTop: 0 }}>
          Log out of this device?
        </div>
        <p className="muted" style={{ fontSize: 13.5, marginTop: 4 }}>
          Your account, balance and open bets stay safe on Stellar. Bets you placed still pay out. Sign back in any time
          {u.signerKind === "passkey" ? " with your passkey." : " from this browser."}
        </p>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginTop: 18 }}>
          <button className="btn ghost" type="button" onClick={() => setBye(false)}>
            Stay
          </button>
          <button className="btn primary" type="button" onClick={leave} disabled={busy}>
            Log out
          </button>
        </div>
      </Sheet>
    </section>
  );
}
