// Shared pieces, built on the approved Volt stylesheet (web/DESIGN.md, design/prototype.html).
import { useEffect, useRef, useState, type ReactNode } from "react";

import { outcomeFor } from "./lib/outcome";
import { Icon } from "./icons";
import type { FxView, MarketCard as Card } from "./lib/api";
import { useFx } from "./lib/data";
import { formatSigned, cents, formatNgn, formatRate, formatUsd, percent } from "./lib/money";

/** The logo: one file (public/brand/mark.svg), so a new logo is a one-file change. */
export function Logo({ size = 28 }: { size?: number }) {
  return <img className="logo" src="/brand/mark.svg" alt="" width={size} height={size} />;
}

// ---------- money ----------

const HIDE_KEY = "banter.hideBalance";
const hideListeners = new Set<(v: boolean) => void>();

/** The balance eye (like OPay): hides every balance figure on this device until shown again. */
export function useBalanceHidden(): [boolean, (v: boolean) => void] {
  const [hidden, setHidden] = useState(() => localStorage.getItem(HIDE_KEY) === "1");
  useEffect(() => {
    hideListeners.add(setHidden);
    return () => void hideListeners.delete(setHidden);
  }, []);
  return [
    hidden,
    (v) => {
      localStorage.setItem(HIDE_KEY, v ? "1" : "0");
      hideListeners.forEach((f) => f(v));
    },
  ];
}

export const HIDDEN = "••••••";

/** "≈ ₦1,782,672 ₦1,505/$", or nothing when the rate is stale. */
export function Naira({ stroops, fx, className = "ngn" }: { stroops: bigint; fx?: FxView; className?: string }) {
  const q = useFx();
  const rate = fx ?? q.data;
  const n = formatNgn(stroops, rate);
  // Nothing to estimate on zero.
  if (!n || stroops === 0n) return null;
  return (
    <span className={className}>
      {n}
      <span className="rate">{formatRate(rate)}</span>
    </span>
  );
}

/** Deep enough for white initials (5.9:1 or better), and none of them YES green or NO red. */
const PEOPLE = ["#4B4FC4", "#2563A8", "#0F6E78", "#8A3B8F", "#8A5A12", "#4A5766", "#6D3FC0", "#9A3A78"];
/** The same person is the same colour everywhere. */
function colourOf(handle: string): string {
  let x = 3;
  for (const c of handle) x = Math.imul(x ^ c.charCodeAt(0), 16777619);
  return PEOPLE[((x ^ (x >>> 15)) >>> 0) % PEOPLE.length];
}

export function Avatar({ handle, size }: { handle: string; size?: number }) {
  return (
    <span className="av" style={{ background: colourOf(handle), color: "#fff", ...(size ? { width: size, height: size, fontSize: Math.max(10, Math.round(size * 0.34)) } : {}) }}>
      {handle.slice(0, 2).toUpperCase()}
    </span>
  );
}

/** A circle's crest: its initials on ink. */
export function CircleCrest({ name, size }: { name: string; size?: number }) {
  const initials = name
    .split(/\s+/)
    .map((w) => w[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
  return (
    <span className="crest" style={{ background: "var(--ink)", ...(size ? { width: size, height: size } : {}) }}>
      {initials}
    </span>
  );
}

export const shortAddr = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

export function TxLink({ href, label = "View on Stellar Expert" }: { href: string; label?: string }) {
  return (
    <a className="tx" href={href} target="_blank" rel="noopener noreferrer">
      {label} <Icon name="ext" />
    </a>
  );
}

// ---------- time ----------

export function closesIn(closeAt: string, now = Date.now()): string {
  const ms = Date.parse(closeAt) - now;
  if (ms <= 0) return "Closed";
  if (ms < 120_000) return `${Math.ceil(ms / 1000)}s`;
  const h = Math.floor(ms / 3_600_000);
  if (h >= 24) return `${Math.floor(h / 24)}d ${h % 24}h`;
  if (h >= 1) return `${h}h ${Math.floor((ms % 3_600_000) / 60_000)}m`;
  return `${Math.max(1, Math.floor(ms / 60_000))}m`;
}

export const localTime = (iso: string) =>
  new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso)).replace(",", "");

// ---------- market card ----------

/** The full settlement rule, folded behind a small link (owner, 2026-12-21: cards stay clean). */
export function Rules({ text, label = "Rules", single }: { text: string; label?: string; single?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className="rules-row">
        <button type="button" className="rules-link" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "Hide rules" : label}
          <Icon name="chev" size={12} style={{ transform: open ? "rotate(90deg)" : undefined }} />
        </button>
        {single && <span title="One data source settles this market">Single source</span>}
      </div>
      {open && <div className="rule">{text}</div>}
    </>
  );
}

const STATUS: Record<Card["status"], string | undefined> = {
  draft: undefined,
  open: undefined,
  closed: "Betting closed",
  resolved_yes: "Settled YES",
  resolved_no: "Settled NO",
  void: "Void, refunded",
};

/** "30 May": months away, the hour doesn't help anyone. */
const localDay = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });

/** "You: NO $10.00 · pays $26.32", for each side the viewer holds. */
export function MyPosition({ m }: { m: Card }) {
  const [hidden] = useBalanceHidden();
  const o = outcomeFor(m);
  if (o) {
    const line = o.kind === "refunded" ? `Refunded ${formatUsd(o.got)}.` : o.got > 0n ? `You called it: paid ${formatUsd(o.got)}.` : `Not this time. You lost ${formatUsd(o.staked)}.`;
    return (
      <p className={`mine res ${o.kind}`}>
        <span>{hidden ? HIDDEN : line}</span>
        {!hidden && o.kind !== "refunded" && <b>{formatSigned(o.net)}</b>}
      </p>
    );
  }
  if (m.status !== "open") return null;
  const parts = (["yes", "no"] as const)
    .filter((s) => BigInt(m.mine[s].paidIn) > 0n)
    .map((s) => (
      <span key={s}>
        <b className={s === "yes" ? "y" : "n"}>{s.toUpperCase()}</b> {hidden ? HIDDEN : formatUsd(BigInt(m.mine[s].paidIn))} · pays {hidden ? HIDDEN : formatUsd(BigInt(m.mine[s].payout))}
      </span>
    ));
  if (!parts.length) return null;
  return <p className="mine">You: {parts.reduce<ReactNode[]>((acc, p, i) => (i ? [...acc, " · ", p] : [p]), [])}</p>;
}

/** Replays only: the match is long over, so anyone who wants to be sure of a win can look. */
function Peek({ score }: { score: string }) {
  const [shown, setShown] = useState(false);
  return shown ? (
    <p className="peek">It really finished {score}.</p>
  ) : (
    <button className="peek" type="button" onClick={() => setShown(true)}>
      <Icon name="eye" size={14} />
      Peek at the real score
    </button>
  );
}

/** Re-render every second while a market is about to close (replay countdowns). */
function useTicking(closeAt: string) {
  const [, setT] = useState(0);
  useEffect(() => {
    if (Date.parse(closeAt) - Date.now() > 130_000) return;
    const id = setInterval(() => setT((x) => x + 1), 1000);
    return () => clearInterval(id);
  }, [closeAt]);
}

/** A picture that steps aside for the club's letters if it can't load. */
function Picture({ name, url, className }: { name: string; url?: string; className: string }) {
  const [broken, setBroken] = useState(false);
  if (!url || broken) {
    return (
      <span className="crest" style={{ background: "var(--ink)" }} role="img" aria-label={name}>
        {name.replace(/[^A-Za-z]/g, "").slice(0, 3).toUpperCase()}
      </span>
    );
  }
  const img = <img className={className === "badge" ? "badge" : undefined} src={url} alt={name} loading="lazy" onError={() => setBroken(true)} />;
  return className === "face" ? <span className="face">{img}</span> : img;
}

/** The player's face, or the clubs' badges. */
export function MarketArt({ art }: { art: Card["art"] }) {
  if (!art || (!art.face && !art.badges.length)) return null;
  if (art.face) return <Picture key={art.face.url} name={art.face.name} url={art.face.url} className="face" />;
  return (
    <span className="pair">
      {art.badges.map((b) => (
        <Picture key={b.name} name={b.name} url={b.url} className="badge" />
      ))}
    </span>
  );
}

/** The full market card in chat. "$10 pays $X" uses the live quote when one is passed in. */
export function MarketCard({ m, onBet, pays }: { m: Card; onBet?: (side: "yes" | "no") => void; pays?: { yes?: bigint; no?: bigint } }) {
  useTicking(m.closeAt);
  const open = m.status === "open" && Date.parse(m.closeAt) > Date.now();
  const status = STATUS[m.status] ? `${STATUS[m.status]}${m.result?.score ? ` · ${m.result.score}` : ""}` : !open ? (m.replay ? "Closed. Checking the real result…" : "Betting closed") : undefined;
  return (
    <div className="card mk" data-market={m.id}>
      <div className="mk-hd">
        <MarketArt art={m.art} />
        <div className="t">
          <div className="mk-q" style={{ marginTop: 2 }}>
            {m.question}
          </div>
          <div className="mk-sub">
            {m.match ? `${m.match.home} v ${m.match.away} · ` : m.season ? `${m.season.league} · ` : ""}Closes {m.season ? localDay(m.closeAt) : localTime(m.closeAt)}
          </div>
        </div>
        <div className="chance">
          <b>{percent(m.yesBps)}</b>
          <small>chance</small>
        </div>
      </div>
      <Rules text={m.ruleText} single={m.sourceMode === "single"} />
      {status && <p className="mk-status">{status}</p>}
      {open && onBet && (
        <div className="yn">
          <button className="yes" type="button" onClick={() => onBet("yes")}>
            <b>Yes {cents(m.yesBps)}</b>
            {pays?.yes !== undefined && <small>$10 pays {formatUsd(pays.yes)}</small>}
          </button>
          <button className="no" type="button" onClick={() => onBet("no")}>
            <b>No {cents(10_000 - m.yesBps)}</b>
            {pays?.no !== undefined && <small>$10 pays {formatUsd(pays.no)}</small>}
          </button>
        </div>
      )}
      {open && m.replay?.peek && <Peek score={m.replay.peek} />}
      <MyPosition m={m} />
      <div className="mk-meta">
        <span className="row-m">
          <span className="pot">{formatUsd(BigInt(m.pot))}</span>
          <Naira stroops={BigInt(m.pot)} />
        </span>
        <span className="row-m">
          {m.whoIsIn.length > 0 && <span>{new Set(m.whoIsIn.map((w) => w.handle)).size} in</span>}
          {open && (
            <>
              <Icon name="clock" size={14} /> {closesIn(m.closeAt)}
            </>
          )}
        </span>
      </div>
    </div>
  );
}

/** BanterAI's draft, before anyone taps Create. */
export function DraftCard({ m, onCreate, onSkip, busy }: { m: Card; onCreate: () => void; onSkip: () => void; busy?: boolean }) {
  return (
    <div className="card mk draft" data-market={m.id}>
      <div className="mk-hd">
        <MarketArt art={m.art} />
        <div className="t">
          <div className="mk-q" style={{ marginTop: 2 }}>
            {m.question}
          </div>
          <div className="mk-sub">Closes {localTime(m.closeAt)}</div>
        </div>
      </div>
      <Rules text={m.ruleText} single={m.sourceMode === "single"} />
      <div className="mk-sub" style={{ marginTop: 8 }}>
        Opening chance {percent(m.p0Bps)}.
      </div>
      <div className="acts">
        <button className="btn primary" style={{ height: 40, fontSize: 14 }} type="button" onClick={onCreate} disabled={busy}>
          {busy ? "Opening on Stellar…" : "Create market"}
        </button>
        <button className="btn ghost" style={{ height: 40, fontSize: 14 }} type="button" onClick={onSkip} disabled={busy}>
          Not now
        </button>
      </div>
    </div>
  );
}

// ---------- sheets, toggles, toasts ----------

/** Bottom sheet on phones, centred dialog on laptops; closes on the button, the scrim or Escape. */
export function Sheet({ open, onClose, labelledBy, children }: { open: boolean; onClose: () => void; labelledBy: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>("input, button:not(.x)")?.focus();
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("keydown", esc);
      prev?.focus?.();
    };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      <div className={`scrim${open ? " on" : ""}`} onClick={onClose} />
      <div className={`sheet${open ? " on" : ""}`} role="dialog" aria-modal="true" aria-labelledby={labelledBy} aria-hidden={!open} ref={ref}>
        <div className="grab" />
        <button className="x" type="button" onClick={onClose} aria-label="Close">
          <Icon name="close" />
        </button>
        {open && children}
      </div>
    </>
  );
}

/**
 * A full-height page beside the chat: docked on the right on laptops, the whole screen on phones.
 * It scrolls on its own. `paused` hands Escape to a dialog opened on top of it; `dark` lets the header run
 * into a dark hero below it.
 */
export function Panel({ open, onClose, title, paused, dark, children }: { open: boolean; onClose: () => void; title: string; paused?: boolean; dark?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>(".panel-bar button")?.focus();
    return () => prev?.focus?.();
  }, [open]);
  useEffect(() => {
    if (!open || paused) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [open, paused]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      <div className={`scrim under${open ? " on" : ""}`} onClick={onClose} />
      <aside className={`panel${open ? " on" : ""}${dark ? " dark" : ""}`} role="dialog" aria-modal="true" aria-label={title} inert={!open} ref={ref}>
        <div className="panel-bar">
          <button className="icon-btn" type="button" onClick={onClose} aria-label="Close">
            <Icon name="close" />
          </button>
          <b>{title}</b>
        </div>
        <div className="panel-body">{open && children}</div>
      </aside>
    </>
  );
}

export function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      className="toggle"
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={() => onChange(!on)}
      onKeyDown={(e) => {
        if (e.key === " " || e.key === "Enter") {
          e.preventDefault();
          onChange(!on);
        }
      }}
    />
  );
}

let toastFn: (msg: string) => void = () => {};
export const toast = (msg: string) => toastFn(msg);

export function Toaster() {
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    let t: ReturnType<typeof setTimeout>;
    toastFn = (m) => {
      setMsg(m);
      clearTimeout(t);
      t = setTimeout(() => setMsg(null), 2600);
    };
  }, []);
  return (
    <div className="toast" role="status" hidden={!msg}>
      {msg}
    </div>
  );
}

export async function copy(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast(`${what} copied`);
  } catch {
    toast("Couldn't copy. Select and copy it instead.");
  }
}
