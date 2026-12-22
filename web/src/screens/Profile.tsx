import { useState } from "react";
import { Link } from "react-router";

import { Avatar, HIDDEN, Sheet, copy, shortAddr, useBalanceHidden } from "../components";
import { Icon } from "../icons";
import { useMe, useRecord } from "../lib/data";
import { formatUsd } from "../lib/money";
import { logOut } from "../lib/wallet";
import { signed } from "./Table";

export function Profile() {
  const me = useMe();
  const record = useRecord();
  const [hidden] = useBalanceHidden();
  const [bye, setBye] = useState(false);
  const [busy, setBusy] = useState(false);
  const u = me.data?.user;
  if (!u) return null;
  const r = record.data;
  const back = u.signerKind === "passkey" ? "with your passkey" : "from this browser";
  const leave = async () => {
    setBusy(true);
    await logOut().catch(() => {});
    // A clean load of the landing page: nothing from the signed-in session stays in memory.
    window.location.replace("/");
  };
  return (
    <section className="screen on" data-screen="profile">
      <div className="bar">
        <div className="grow">
          <h1>Profile</h1>
        </div>
      </div>
      <div className="pad">
        <div className="card inkcard pf">
          <div className="pf-who">
            <Avatar handle={u.handle} size={60} />
            <div>
              <h2>@{u.handle}</h2>
              <div className="addr">
                {shortAddr(u.accountAddress)}
                <button type="button" aria-label="Copy account address" onClick={() => copy(u.accountAddress, "Address")}>
                  <Icon name="copy" size={14} />
                </button>
                {u.signerKind === "demo" && <span className="tag demo">Demo wallet</span>}
              </div>
            </div>
          </div>
          {r && r.calls > 0 ? (
            <>
              <dl className="pf-rec">
                <div>
                  <dt>Calls right</dt>
                  <dd>
                    {r.correct} of {r.calls}
                  </dd>
                </div>
                <div>
                  <dt>Profit</dt>
                  <dd>{hidden ? HIDDEN : signed(r.pnl)}</dd>
                </div>
              </dl>
              {r.best && (
                <p className="pf-best">
                  <span>Best call</span>
                  <b>{r.best.question}</b>
                  <span>{hidden ? HIDDEN : signed(r.best.pnl)}</span>
                </p>
              )}
            </>
          ) : (
            <p className="pf-none">{r ? "Your record starts when your first market settles." : " "}</p>
          )}
        </div>

        <div className="h2">Safety</div>
        <div className="card list">
          <div className="set">
            <Icon name="shield" />
            <span className="grow">
              <b>Limits</b>
              <p>
                {formatUsd(BigInt(u.perBetLimit))} per position · {formatUsd(BigInt(u.dailyLimit))} per day. {me.data && `${formatUsd(BigInt(me.data.leftToday))} left today.`}
              </p>
            </span>
          </div>
          <div className="set">
            <Icon name="auth" />
            <span className="grow">
              <b>{u.signerKind === "passkey" ? "Passkey" : "Demo wallet"}</b>
              <p>{u.signerKind === "passkey" ? "Your device's passkey signs every position." : "A key kept in this browser signs every position. It doesn't move to other devices."}</p>
            </span>
          </div>
          <Link className="set li" to="/ledger" style={{ padding: 14 }}>
            <Icon name="list" />
            <span className="grow">
              <b>Ledger</b>
              <p>Positions, payouts and refunds with Stellar links</p>
            </span>
            <Icon name="chev" />
          </Link>
        </div>
        <div className="pf-end">
          <button className="btn ghost block logout" type="button" onClick={() => setBye(true)}>
            <Icon name="out" />
            Log out
          </button>
          <p className="muted" style={{ fontSize: 12.5, marginTop: 8, textAlign: "center" }}>
            Your account and money stay on Stellar. Sign back in any time {back}.
          </p>
        </div>
      </div>
      <Sheet open={bye} onClose={() => setBye(false)} labelledBy="bye-title">
        <div className="mk-q" id="bye-title" style={{ fontSize: 20, marginTop: 0 }}>
          Log out of this device?
        </div>
        <p className="muted" style={{ fontSize: 13.5, marginTop: 4 }}>
          Your account, balance and open positions stay safe on Stellar, and still pay out. Sign back in any time {back}.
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
