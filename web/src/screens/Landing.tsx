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
          Testnet only. Bets use free test dollars, never real money. A real launch would need licensing and an audited wallet.
        </p>
      </div>
    </section>
  );
}
