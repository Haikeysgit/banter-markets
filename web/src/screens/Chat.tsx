import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router";

import { Avatar, CircleCrest, DraftCard, MarketCard, toast } from "../components";
import { Icon } from "../icons";
import { ApiError, api, type MarketCard as Card, type Message } from "../lib/api";
import { keys, useCircleMarkets, useCircles, useLiveChannels, useMe, useMembers, useMessages } from "../lib/data";
import { formatUsd } from "../lib/money";
import { useVisibleArea } from "../lib/viewport";
import { BetSheet } from "./BetSheet";
import { GroupInfo } from "./GroupInfo";
import { Table } from "./Table";

/** Each one works whatever the fixture list: they're about a next match, not one that may not exist. */
const SUGGEST = ["@BanterAI Saka scores 2+", "@BanterAI Arsenal win their next match", "@BanterAI over 2.5 goals in the Liverpool game"];

/** A circle's chat: friends, BanterAI and the markets it drafts, live. */
export function Chat() {
  const { id = "" } = useParams();
  const me = useMe();
  const circles = useCircles();
  const messages = useMessages(id);
  const markets = useCircleMarkets(id);
  const members = useMembers(id);
  const qc = useQueryClient();
  const [bet, setBet] = useState<{ market: Card; side: "yes" | "no" } | null>(null);
  const [info, setInfo] = useState(false);
  const [table, setTable] = useState(false);
  // After a message tags BanterAI, show it thinking until its reply arrives (or a minute passes).
  const [waitingSince, setWaitingSince] = useState<number | null>(null);
  const replied = waitingSince !== null && (messages.data ?? []).some((m) => !m.author && Date.parse(m.createdAt) >= waitingSince - 2000);
  useEffect(() => {
    if (replied) setWaitingSince(null);
  }, [replied]);
  useEffect(() => {
    if (waitingSince === null) return;
    const t = setTimeout(() => setWaitingSince(null), 60_000);
    return () => clearTimeout(t);
  }, [waitingSince]);
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  /** At the newest message (or close enough): new ones keep it there. Reading older ones: left alone. */
  const atEnd = useRef(true);
  const [away, setAway] = useState(false);
  const toEnd = () => {
    atEnd.current = true;
    setAway(false);
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
  };
  useVisibleArea();
  useLiveChannels([`circle:${id}`]);

  const circle = circles.data?.find((c) => c.id === id);
  const byId = useMemo(() => new Map((markets.data ?? []).map((m) => [m.id, m])), [markets.data]);
  // An edited draft is posted again: show its card once, at its latest message.
  const lastCardFor = useMemo(() => {
    const m = new Map<string, string>();
    for (const msg of messages.data ?? []) if (msg.marketId) m.set(msg.marketId, msg.id);
    return m;
  }, [messages.data]);

  // What you say yourself always brings you to the end.
  const newest = messages.data?.at(-1);
  useEffect(() => {
    if (newest?.author && newest.author.id === me.data?.user.id) toEnd();
  }, [newest?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // The rest follows size: a new message, a card's picture arriving, the keyboard opening.
  const ready = !!messages.data;
  useEffect(() => {
    if (!scroller.current || !content.current) return;
    const follow = new ResizeObserver(() => atEnd.current && scroller.current?.scrollTo({ top: scroller.current.scrollHeight }));
    follow.observe(scroller.current);
    follow.observe(content.current);
    return () => follow.disconnect();
  }, [ready, id]);
  const onScroll = () => {
    const s = scroller.current!;
    atEnd.current = s.scrollHeight - s.scrollTop - s.clientHeight < 80;
    setAway(!atEnd.current);
  };

  if (messages.error instanceof ApiError && messages.error.status === 403) {
    return (
      <div className="err-page">
        <b>You're not in this circle.</b>
        <p className="muted">
          <Link to="/circles">Back to your circles</Link>
        </p>
      </div>
    );
  }

  const refreshMarkets = () => qc.invalidateQueries({ queryKey: keys.markets(id) });
  const live = circle?.liveMarkets ?? 0;

  return (
    <section className="screen on" data-screen="chat">
      <div className="bar">
        <Link className="icon-btn" to="/circles" aria-label="Back to circles">
          <Icon name="back" />
        </Link>
        <button type="button" onClick={() => setInfo(true)} style={{ display: "flex", alignItems: "center", gap: 12, flex: 1, minWidth: 0, textAlign: "left" }} aria-label="Group info">
          <CircleCrest name={circle?.name ?? "··"} size={38} />
          <div className="grow">
            <h1>
              {circle?.name ?? "Circle"} {circle?.isDemo && <span className="tag demo">Demo</span>}
            </h1>
            <p>
              {members.data?.length ?? circle?.members ?? 0} {(members.data?.length ?? circle?.members) === 1 ? "member" : "members"}
              {live > 0 ? ` · ${live} live ${live === 1 ? "market" : "markets"}` : ""}
            </p>
          </div>
        </button>
        <button className="icon-btn" type="button" aria-label="Circle table" title="Circle table" onClick={() => setTable(true)}>
          <Icon name="trophy" />
        </button>
        <button className="icon-btn" type="button" aria-label="Group info" onClick={() => setInfo(true)}>
          <Icon name="more" />
        </button>
      </div>

      <div className="chat-scroll" ref={scroller} onScroll={onScroll}>
      <div className="chat" ref={content}>
        {messages.data?.length === 0 && (
          <div className="card empty">
            <b>It's just you for now</b>
            <p>Invite friends from group info, then say your piece. Tag @BanterAI with a claim to turn it into a market.</p>
          </div>
        )}
        {messages.data?.map((msg) => (
          <Line
            key={msg.id}
            msg={msg}
            myId={me.data?.user.id}
            market={msg.marketId && lastCardFor.get(msg.marketId) === msg.id ? byId.get(msg.marketId) : undefined}
            onBet={(market, side) => setBet({ market, side })}
            onChanged={refreshMarkets}
          />
        ))}
        {waitingSince !== null && !replied && (
          <div className="agent" aria-live="polite">
            <span className="av">B</span>
            <span className="typing" aria-label="BanterAI is thinking">
              <i />
              <i />
              <i />
            </span>
          </div>
        )}
      </div>
      </div>

      <Composer
        circleId={id}
        demo={!!circle?.isDemo}
        memberHandles={(members.data ?? []).map((m) => m.handle).filter((h) => h !== me.data?.user.handle)}
        onNewest={away ? toEnd : undefined}
        onSent={(t) => /@banterai\b/i.test(t) && setWaitingSince(Date.now())}
      />
      <BetSheet bet={bet} onClose={() => setBet(null)} />
      {circle && <Table open={table} onClose={() => setTable(false)} circle={circle} />}
      {circle && <GroupInfo open={info} onClose={() => setInfo(false)} circle={circle} />}
    </section>
  );
}

function Line({ msg, myId, market, onBet, onChanged }: { msg: Message; myId?: string; market?: Card; onBet: (m: Card, s: "yes" | "no") => void; onChanged: () => void }) {
  if (msg.kind === "market_card") {
    if (!msg.marketId) return null;
    if (!market) return null; // an earlier version of a card that was edited, or still loading
    return (
      <>
        <div className="agent">
          <span className="av">B</span>
          <span>
            <strong>BanterAI</strong> {market.status === "draft" ? "Here's the market:" : "Market is live:"}
          </span>
        </div>
        {market.status === "draft" ? <Draft m={market} onChanged={onChanged} /> : <MarketCard m={market} onBet={(s) => onBet(market, s)} />}
        {market.status !== "draft" && market.creatorId === myId && <ShareButton m={market} />}
        <BetLines m={market} />
      </>
    );
  }
  if (msg.kind === "agent") {
    return (
      <div className="agent">
        <span className="av">B</span>
        <span>
          <strong>BanterAI</strong> {msg.body}
        </span>
      </div>
    );
  }
  if (msg.kind === "system") return <div className="sys">{msg.body}</div>;
  const mine = msg.author?.id === myId;
  if (mine) return <div className="msg me">{msg.body}</div>;
  return (
    <div className="msg-row">
      <Avatar handle={msg.author?.handle ?? "?"} />
      <div className="msg">
        <b>{msg.author?.handle}</b>
        {msg.body}
      </div>
    </div>
  );
}

/** Demo circle only: settle a real past match in about a minute (labeled historical replay). */
function ReplayChip() {
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      await api("/demo/replay", { body: {} });
      toast("Replay is live: pick a side in the next 45 seconds");
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "Couldn't start a replay. Try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <button className="replay" type="button" onClick={run} disabled={busy}>
      <Icon name="clock" size={14} /> {busy ? "Opening a replay…" : "See a market settle in 1 min"}
    </button>
  );
}

/** The creator shares a market: a public link with a preview card, for WhatsApp and the rest. */
function ShareButton({ m }: { m: Card }) {
  const share = async () => {
    try {
      const { url } = await api<{ url: string }>(`/markets/${m.id}/share`, { body: {} });
      if (navigator.share) await navigator.share({ title: m.question, text: `${m.question} Pick a side with me on Banter Markets.`, url }).catch(() => {});
      else {
        await navigator.clipboard.writeText(url);
        toast("Share link copied");
      }
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "Couldn't share. Try again.");
    }
  };
  return (
    <button type="button" className="sys fold" onClick={share}>
      <Icon name="share" size={14} /> {m.shared ? "Share again" : "Share this market"}
    </button>
  );
}

/** The last 3 bets under a market; older ones fold into one line (owner: no flood of bet lines). */
function BetLines({ m }: { m: Card }) {
  const [open, setOpen] = useState(false);
  if (!m.betCount) return null;
  const older = m.betCount - m.recentBets.length;
  return (
    <>
      {older > 0 && !open && (
        <button type="button" className="sys fold" onClick={() => setOpen(true)}>
          {older} more {older === 1 ? "position" : "positions"} · YES {Math.round(m.yesBps / 100)}%
        </button>
      )}
      {(open ? m.whoIsIn.map((w) => ({ ...w, at: "" })) : m.recentBets).map((b, i) => (
        <div className="sys" key={`${b.handle}-${b.side}-${i}`}>
          @{b.handle} took <b className={b.side === "yes" ? "y" : "n"}>{b.side.toUpperCase()}</b> · {formatUsd(BigInt(b.amount))}
        </div>
      ))}
    </>
  );
}

function Draft({ m, onChanged }: { m: Card; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [gone, setGone] = useState(false);
  if (gone) return null;
  const create = async () => {
    setBusy(true);
    try {
      await api(`/markets/${m.id}/create`, { body: {} });
      onChanged();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "Couldn't create the market. Try again.");
    } finally {
      setBusy(false);
    }
  };
  const skip = async () => {
    await api(`/markets/${m.id}/dismiss`, { body: {} }).catch(() => {});
    setGone(true);
  };
  return <DraftCard m={m} onCreate={create} onSkip={skip} busy={busy} />;
}

/** The message box: Enter sends; "@" suggests BanterAI first, then the circle's members. */
function Composer({ circleId, demo, memberHandles, onSent, onNewest }: { circleId: string; demo: boolean; memberHandles: string[]; onSent: (text: string) => void; onNewest?: () => void }) {
  const [text, setText] = useState("");
  /** Messages go out one after another, so they arrive in the order they were written. */
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const at = /(^|\s)@(\w*)$/.exec(text);
  const options = at ? ["BanterAI", ...memberHandles].filter((h) => h.toLowerCase().startsWith(at[2].toLowerCase())).slice(0, 6) : [];

  const pick = (h: string) => {
    setText(text.replace(/@(\w*)$/, `@${h} `));
    setSel(0);
    input.current?.focus();
  };
  const send = (e?: FormEvent, body = text) => {
    e?.preventDefault();
    const t = body.trim();
    if (!t) return;
    if (body === text) setText(""); // the box is free for the next one straight away
    queue.current = queue.current.then(async () => {
      try {
        await api(`/circles/${circleId}/messages`, { body: { body: t } });
        onSent(t);
      } catch (err) {
        toast(err instanceof ApiError ? err.message : "Message not sent. Try again.");
        setText((now) => now || t); // give it back, unless they've started another
      }
    });
  };

  return (
    <div className="composer">
      {onNewest && (
        <button className="to-end" type="button" aria-label="Newest messages" onMouseDown={(e) => e.preventDefault()} onClick={onNewest}>
          <Icon name="down" />
        </button>
      )}
      {options.length > 0 && (
        <div className="mentions" role="listbox" aria-label="Mention">
          {options.map((h, i) => (
            <button key={h} type="button" role="option" aria-selected={i === sel} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(h)}>
              {h === "BanterAI" ? <span className="av">B</span> : <Avatar handle={h} size={26} />}
              {h === "BanterAI" ? "BanterAI" : `@${h}`}
            </button>
          ))}
        </div>
      )}
      <div className="chips" aria-label="Try a message">
        {demo && <ReplayChip />}
        {SUGGEST.map((s) => (
          <button key={s} type="button" onClick={() => send(undefined, s)}>
            {s}
          </button>
        ))}
      </div>
      <form className="inp" onSubmit={send}>
        <input
          ref={input}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setSel(0);
          }}
          onKeyDown={(e) => {
            if (!options.length) return;
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              setSel((s) => (s + (e.key === "ArrowDown" ? 1 : options.length - 1)) % options.length);
            } else if (e.key === "Enter" || e.key === "Tab") {
              e.preventDefault();
              pick(options[sel]);
            }
          }}
          placeholder="Say your piece... (@ to tag BanterAI)"
          autoComplete="off"
          enterKeyHint="send"
          aria-label="Message"
          maxLength={1000}
        />
        {/* Keeping the focus in the box keeps the keyboard up, so a chat can flow. */}
        <button className="send" type="submit" aria-label="Send" disabled={!text.trim()} onMouseDown={(e) => e.preventDefault()}>
          <Icon name="send" />
        </button>
      </form>
    </div>
  );
}
