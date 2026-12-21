import { Link } from "react-router";

import { Icon } from "../icons";

export function Landing() {
  return (
    <section className="screen on" data-screen="landing">
      <div className="land">
        <div className="nav">
          <Link className="wordmark" to="/">
            <span className="mark">
              <Icon name="mark" />
            </span>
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
              Someone says Saka will score. BanterAI makes it a market. Friends back YES or NO with their own amount, the payout locks when they bet, and the match
              result pays the winners automatically.
            </p>
            <div className="cta">
              <Link className="btn primary" to="/start">
                <Icon name="auth" />
                Sign up with passkey
              </Link>
              <Link className="btn ghost" to="/start?mode=signin">
                I already have an account
              </Link>
            </div>
          </div>
          <div className="how">
            <figure className="photo">
              <img
                src="https://images.unsplash.com/photo-1730933900185-6bf7eeefe23f?q=80&w=1200&auto=format&fit=crop"
                alt="Friends watching a football match on a television"
                loading="eager"
              />
              <figcaption>
                Photo: <a href="https://unsplash.com/photos/F1j5txbVebE">Ibrahim Guetar, Unsplash</a>
              </figcaption>
            </figure>
            <div className="over">
              <div className="msg bubble">
                <b>Tunde</b>Saka is scoring against Chelsea on Saturday.
              </div>
              <div className="msg me bubble r">Saka? Chelsea will lock him down.</div>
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
          Testnet only. Bets use free test dollars, never real money. A real launch would need licensing and an audited wallet.
        </p>
      </div>
    </section>
  );
}
