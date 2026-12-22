import type { ReactNode } from "react";
import { BrowserRouter, NavLink, Navigate, Route, Routes, useLocation } from "react-router";

import { Toaster } from "./components";
import { ResultSheet } from "./screens/Result";
import { Icon, IconSprite, type IconName } from "./icons";
import { Logo } from "./components";
import { CircleCrest } from "./components";
import { LiveProvider, useCircles, useMe } from "./lib/data";
import { Chat } from "./screens/Chat";
import { Circles } from "./screens/Circles";
import { Home } from "./screens/Home";
import { Join } from "./screens/Join";
import { Landing } from "./screens/Landing";
import { Ledger } from "./screens/Ledger";
import { Matchday } from "./screens/Matchday";
import { Profile } from "./screens/Profile";
import { SharedMarket } from "./screens/SharedMarket";
import { Start } from "./screens/Start";

/** Phone tabs (four) and laptop rail; the ledger lives on the rail and behind the balance card. */
const NAV: { to: string; label: string; rail: string; icon: IconName; tab: boolean }[] = [
  { to: "/home", label: "Home", rail: "Home", icon: "home", tab: true },
  { to: "/circles", label: "Circles", rail: "Circles", icon: "chat", tab: true },
  { to: "/matchday", label: "Matchday", rail: "Matchday", icon: "ball", tab: true },
  { to: "/ledger", label: "Ledger", rail: "Ledger", icon: "list", tab: false },
  { to: "/profile", label: "Profile", rail: "Profile", icon: "user", tab: true },
];

/** Signed-in screens; signed-out visitors go to the landing page, then back here after signing in. */
function Private({ children }: { children: ReactNode }) {
  const me = useMe();
  const loc = useLocation();
  if (me.isLoading) return <div className="pad muted">Loading…</div>;
  if (!me.data) return <Navigate to={`/start?next=${encodeURIComponent(loc.pathname)}`} replace />;
  return <>{children}</>;
}

/** Laptop right panel: what's live in your circles. */
function SidePanel() {
  const circles = useCircles();
  const live = (circles.data ?? []).filter((c) => c.liveMarkets > 0);
  return (
    <aside className="side" aria-label="Live">
      <div className="h2" style={{ marginTop: 0 }}>
        Live in your circles
      </div>
      {live.length ? (
        <div className="card list">
          {live.map((c) => (
            <NavLink className="li" key={c.id} to={`/c/${c.id}`}>
              <CircleCrest name={c.name} />
              <span className="grow">
                <b>{c.name}</b>
              </span>
              <span className="pill">{c.liveMarkets} live</span>
            </NavLink>
          ))}
        </div>
      ) : (
        <div className="card empty">
          <b>No live markets yet</b>
          <p>Tag @BanterAI with a claim in any circle to start one.</p>
        </div>
      )}
    </aside>
  );
}

function Shell({ children }: { children: ReactNode }) {
  const loc = useLocation();
  // The tab bar gives way to the composer inside a circle chat.
  const inChat = loc.pathname.startsWith("/c/");
  return (
    <div className="app">
      <nav className="rail" aria-label="Main">
        <NavLink className="wordmark" to="/home">
          <Logo />
          Banter Markets
        </NavLink>
        {NAV.map((n) => (
          <NavLink key={n.to} className={({ isActive }) => `nv${isActive ? " on" : ""}`} to={n.to}>
            <Icon name={n.icon} />
            {n.rail}
          </NavLink>
        ))}
      </nav>
      <main className="main">{children}</main>
      <SidePanel />
      <ResultSheet />
      {!inChat && (
        <nav className="tabs" aria-label="Main">
          {NAV.filter((n) => n.tab).map((n) => (
            <NavLink key={n.to} to={n.to} className={({ isActive }) => (isActive ? "on" : "")}>
              <Icon name={n.icon} />
              {n.label}
            </NavLink>
          ))}
        </nav>
      )}
    </div>
  );
}

function Routed() {
  const me = useMe();
  const signedIn = !!me.data;
  const p = (el: ReactNode) => (
    <Private>
      <Shell>{el}</Shell>
    </Private>
  );
  return (
    <LiveProvider enabled={signedIn}>
      <Routes>
        <Route path="/" element={me.isLoading ? null : signedIn ? <Navigate to="/home" replace /> : <Landing />} />
        <Route path="/start" element={<Start />} />
        <Route path="/join/:code" element={<Join />} />
        <Route path="/m/:shareId" element={<SharedMarket />} />
        <Route path="/home" element={p(<Home />)} />
        <Route path="/circles" element={p(<Circles />)} />
        <Route path="/c/:id" element={p(<Chat />)} />
        <Route path="/ledger" element={p(<Ledger />)} />
        <Route path="/matchday" element={p(<Matchday />)} />
        {/* Ranks moved into each circle and onto Matchday (2026-12-22); old links still land somewhere useful. */}
        <Route path="/leaderboard" element={<Navigate to="/matchday" replace />} />
        <Route path="/profile" element={p(<Profile />)} />
        <Route
          path="*"
          element={
            <div className="err-page">
              <b>That page doesn't exist.</b>
              <p className="muted">
                <a href="/">Go to Banter Markets</a>
              </p>
            </div>
          }
        />
      </Routes>
    </LiveProvider>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <IconSprite />
      <Routed />
      <Toaster />
    </BrowserRouter>
  );
}
