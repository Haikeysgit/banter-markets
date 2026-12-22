import { useState } from "react";
import { Link } from "react-router";

import { tryDemo } from "../lib/wallet";

import { Icon } from "../icons";
import { Logo } from "../components";

export function Landing() {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const demo = async () => {
    setBusy(true);
    setErr(null);
    try {
      const circleId = await tryDemo();
      // A full load into the circle: signing up flips "/" to the signed-in redirect, which
      // would otherwise win the race and land on /home.
      window.location.assign(`/c/${circleId}`);
    } catch (e) {
      setErr((e as Error).message || "The demo didn't start. Try again.");
      setBusy(false);
    }
  };
  return (
    <section className="screen on" data-screen="landing">
      <div className="land">
        <div className="nav">
          <Link className="wordmark" to="/">
            <Logo />
            Banter Markets
          </Link>
          <Link className="btn ghost" style={{ height: 40, padding: "0 14px", fontSize: 14 }} to="/start?mode=signin">
            Log in
          </Link>
        </div>
        <div className="land-grid">
          <div className="hero">
            <h2>Settle the argument.</h2>
            <p className="lead">Your group chat's hottest take, turned into a live market.</p>
            <p className="body">
              Someone says Saka will score. BanterAI makes it a market. Friends back YES or NO with their own amount, the payout locks when they do, and the match
              result pays the winners automatically.
            </p>
            <div className="cta">
              <button className="btn primary" type="button" onClick={demo} disabled={busy}>
                {busy ? "Setting up your demo…" : "Try the demo"}
                <Icon name="send" />
              </button>
              <Link className="btn ghost" to="/start">
                Get started
              </Link>
            </div>
            {err && <p className="err" role="alert">{err}</p>}
            <p className="muted" style={{ fontSize: 13, marginTop: 10 }}>
              The demo needs nothing from you: a demo wallet, $1,000 of test dollars and a circle of friends with live markets. Takes about ten seconds.
            </p>
          </div>
          <div className="how">
            <figure className="photo">
              <img
                src="https://images.unsplash.com/photo-1730933900185-6bf7eeefe23f?q=80&w=1200&auto=format&fit=crop"
                alt="Friends watching a football match on a television"
                loading="eager"
              />
            </figure>
            <div className="over">
              <div className="msg bubble">
                <b>Tunde</b>Saka is scoring against Chelsea on Saturday.
              </div>
              <div className="msg me bubble r">Saka? Chelsea will lock him down.</div>
              {/* An example of what a market looks like; not live data. */}
              <div className="card mk" aria-label="Example market">
                <div className="mk-hd">
                  <span className="face">
                    <img src="https://r2.thesportsdb.com/images/media/player/cutout/7np7651788606735.png/small" alt="Bukayo Saka" />
                  </span>
                  <div className="t">
                    <div className="mk-q" style={{ marginTop: 2 }}>
                      Will Saka score vs Chelsea?
                    </div>
                    <div className="mk-sub">Arsenal v Chelsea · example</div>
                  </div>
                  <div className="chance">
                    <b>62%</b>
                    <small>chance</small>
                  </div>
                </div>
                <div className="yn">
                  <Link className="yes" to="/start">
                    <b>Yes 62¢</b>
                    <small>$10 pays $16.07</small>
                  </Link>
                  <Link className="no" to="/start">
                    <b>No 38¢</b>
                    <small>$10 pays $26.05</small>
                  </Link>
                </div>
              </div>
              <div className="card float">
                <span className="ok">
                  <Icon name="check" size={16} />
                </span>
                <span>
                  <b>BanterAI made it a market</b>
                  <br />
                  <span className="muted">Settled from the match result, paid on Stellar</span>
                </span>
              </div>
            </div>
          </div>
        </div>
        <p className="fine">
          <Icon name="info" size={16} style={{ marginTop: 1 }} />
          Testnet only. Everything uses free test dollars, never real money. A real launch would need licensing and an audited wallet.
        </p>
        <p className="credit">
          Photo by <a href="https://unsplash.com/photos/F1j5txbVebE">Ibrahim Guetar</a> on Unsplash.
        </p>
      </div>
    </section>
  );
}
