import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";

import { CircleCrest, Sheet, Toggle, copy } from "../components";
import { Icon } from "../icons";
import { ApiError, api } from "../lib/api";
import { keys, useCircles } from "../lib/data";

export const inviteLink = (code: string) => `${location.origin}/join/${code}`;

function ago(iso: string) {
  const m = Math.floor((Date.now() - Date.parse(iso)) / 60_000);
  if (m < 1) return "now";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

/** The circles list first, then each circle's chat (owner, 2026-12-18). */
export function Circles() {
  const circles = useCircles();
  const [q, setQ] = useSearchParams();
  const creating = q.get("new") === "1";
  return (
    <section className="screen on" data-screen="circles">
      <div className="bar">
        <div className="grow">
          <h1>Circles</h1>
          <p>Private groups · invite link only</p>
        </div>
        <button className="btn primary" style={{ height: 40, padding: "0 14px", fontSize: 14 }} type="button" onClick={() => setQ({ new: "1" })}>
          <Icon name="plus" size={18} />
          New circle
        </button>
      </div>
      <div className="pad">
        {circles.isLoading ? (
          <p className="muted">Loading…</p>
        ) : circles.data?.length ? (
          <div className="card list">
            {circles.data.map((c) => (
              <Link className="li" key={c.id} to={`/c/${c.id}`}>
                <CircleCrest name={c.name} />
                <span className="grow">
                  <b>{c.name}</b>
                  <p>{c.lastMessage ? `${c.lastMessage.author ? c.lastMessage.author.handle : "BanterAI"}: ${c.lastMessage.body}` : `${c.members} ${c.members === 1 ? "member" : "members"} · no messages yet`}</p>
                </span>
                <span style={{ textAlign: "right" }}>
                  {c.lastMessage && (
                    <span className="muted" style={{ fontSize: 11.5, fontWeight: 600, display: "block" }}>
                      {ago(c.lastMessage.createdAt)}
                    </span>
                  )}
                  {c.liveMarkets > 0 && <span className="pill">{c.liveMarkets} live</span>}
                </span>
              </Link>
            ))}
          </div>
        ) : (
          <div className="card empty">
            <b>No circles yet</b>
            <p>Start one for your football friends, or open an invite link a friend sends you.</p>
          </div>
        )}
        <p className="muted" style={{ fontSize: 12.5, marginTop: 12 }}>
          To join a friend's circle, open the invite link they send you. Circles hold up to 50 people.
        </p>
      </div>
      <NewCircle open={creating} onClose={() => setQ({})} />
    </section>
  );
}

function NewCircle({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const nav = useNavigate();
  const circles = useCircles();
  const [name, setName] = useState("");
  const [listens, setListens] = useState(true);
  const [busy, setBusy] = useState(false);
  const [serverErr, setServerErr] = useState<string | null>(null);
  const [made, setMade] = useState<{ id: string; name: string; inviteCode: string } | null>(null);
  const clean = name.trim().replace(/\s+/g, " ");
  const dupe = circles.data?.some((c) => c.name.toLowerCase() === clean.toLowerCase());
  const err = !name ? null : clean.length < 3 ? "Give it at least 3 characters." : clean.length > 40 ? "Keep it to 40 characters." : dupe ? "You already have a circle with that name." : null;

  const close = () => {
    setName("");
    setMade(null);
    setServerErr(null);
    onClose();
  };
  const create = async () => {
    setBusy(true);
    setServerErr(null);
    try {
      const c = await api<{ id: string; name: string; inviteCode: string }>("/circles", { body: { name: clean, agentListens: listens } });
      await qc.invalidateQueries({ queryKey: keys.circles });
      setMade(c);
    } catch (e) {
      setServerErr(e instanceof ApiError ? e.message : "Couldn't create the circle. Try again.");
    } finally {
      setBusy(false);
    }
  };
  const link = made ? inviteLink(made.inviteCode) : "";
  const share = made ? `https://wa.me/?text=${encodeURIComponent(`Join my circle "${made.name}" on Banter Markets: ${link}`)}` : "";

  return (
    <Sheet open={open} onClose={close} labelledBy="newc-title">
      {!made ? (
        <>
          <div className="mk-q" id="newc-title" style={{ fontSize: 20, marginTop: 0 }}>
            New circle
          </div>
          <p className="muted" style={{ fontSize: 13, marginTop: 2 }}>
            A private group for your football arguments. Only people with the invite link can join.
          </p>
          <label className="field">
            <span>Circle name</span>
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="e.g. Sunday League Lads" autoComplete="off" />
          </label>
          {(err || serverErr) && <p className="err">{err ?? serverErr}</p>}
          <div className="set" style={{ padding: "14px 0 0", border: 0 }}>
            <Icon name="chat" />
            <span className="grow">
              <b>BanterAI listens to arguments</b>
              <p>Suggests markets when friends disagree. You can turn this off later.</p>
            </span>
            <Toggle on={listens} onChange={setListens} label="BanterAI listens to arguments" />
          </div>
          <div className="facts" style={{ marginTop: 14 }}>
            <div>
              <span>Members</span>
              <b>Up to 50</b>
            </div>
            <div>
              <span>Who can join</span>
              <b>Invite link only</b>
            </div>
          </div>
          <button className="btn primary block" style={{ marginTop: 16 }} type="button" disabled={busy || !name || !!err} onClick={create}>
            {busy ? "Creating…" : "Create circle"}
          </button>
        </>
      ) : (
        <>
          <div className="done" style={{ paddingTop: 4 }}>
            <div className="ok">
              <Icon name="check" size={26} />
            </div>
            <h2 id="newc-title">Circle created</h2>
            <p>Send this link to your friends. Anyone with it can join.</p>
          </div>
          <div className="addr-box">{link}</div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginTop: 12 }}>
            <button className="btn ghost" type="button" onClick={() => copy(link, "Invite link")}>
              <Icon name="copy" />
              Copy link
            </button>
            <a className="btn ghost" href={share} target="_blank" rel="noopener noreferrer">
              <Icon name="share" />
              Share
            </a>
          </div>
          <button
            className="btn primary block"
            style={{ marginTop: 10 }}
            type="button"
            onClick={() => {
              close();
              nav(`/c/${made.id}`);
            }}
          >
            Open circle
          </button>
        </>
      )}
    </Sheet>
  );
}
