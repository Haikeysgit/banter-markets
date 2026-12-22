import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";

import { Avatar, CircleCrest, Panel, Sheet, Toggle, copy, toast } from "../components";
import { Icon } from "../icons";
import { ApiError, api, type CircleSummary, type Member } from "../lib/api";
import { keys, useMe, useMembers } from "../lib/data";
import { inviteLink } from "./Circles";

type Confirm = { kind: "leave" } | { kind: "remove"; member: Member } | null;

/** Members shown before "View all", so the settings below stay within reach in a big circle. */
const FIRST = 8;

/** You first, then the owner, then everyone else by name. */
function inOrder(members: Member[], myId?: string): Member[] {
  const rank = (m: Member) => (m.id === myId ? 0 : m.role === "owner" ? 1 : 2);
  return [...members].sort((a, b) => rank(a) - rank(b) || a.handle.localeCompare(b.handle));
}

/** Group info, like WhatsApp (owner, 2026-12-21): who's in, the invite link, settings, leave. */
export function GroupInfo({ open, onClose, circle }: { open: boolean; onClose: () => void; circle: CircleSummary }) {
  const me = useMe();
  const members = useMembers(circle.id);
  const qc = useQueryClient();
  const nav = useNavigate();
  const [confirm, setConfirm] = useState<Confirm>(null);
  const [busy, setBusy] = useState(false);
  const [all, setAll] = useState(false);
  const [find, setFind] = useState<string | null>(null);
  const isOwner = circle.ownerId === me.data?.user.id;
  const link = inviteLink(circle.inviteCode);
  const count = members.data?.length ?? circle.members;

  // Each visit starts at the top level again.
  useEffect(() => {
    if (open) return;
    setAll(false);
    setFind(null);
    setConfirm(null);
  }, [open]);

  const ordered = useMemo(() => inOrder(members.data ?? [], me.data?.user.id), [members.data, me.data?.user.id]);
  const q = (find ?? "").trim().replace(/^@/, "").toLowerCase();
  const matching = q ? ordered.filter((m) => m.handle.includes(q)) : ordered;
  const shown = all || q ? matching : matching.slice(0, FIRST);

  const act = async (fn: () => Promise<unknown>, after: () => void) => {
    setBusy(true);
    try {
      await fn();
      after();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "That didn't work. Try again.");
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  };

  const setListens = (v: boolean) =>
    act(
      () => api(`/circles/${circle.id}`, { method: "PATCH", body: { agentListens: v } }),
      () => qc.invalidateQueries({ queryKey: keys.circles }),
    );

  const leave = () =>
    act(
      () => api(`/circles/${circle.id}/leave`, { body: {} }),
      () => {
        qc.invalidateQueries({ queryKey: keys.circles });
        nav("/circles", { replace: true });
      },
    );
  const remove = (m: Member) =>
    act(
      () => api(`/circles/${circle.id}/members/${m.id}`, { method: "DELETE" }),
      () => {
        qc.invalidateQueries({ queryKey: keys.members(circle.id) });
        qc.invalidateQueries({ queryKey: keys.circles }); // the invite link changed
      },
    );

  return (
    <>
      <Panel open={open} onClose={onClose} title="Group info" paused={!!confirm} dark>
        <div className="gi-hero">
          <CircleCrest name={circle.name} size={84} />
          <h2>{circle.name}</h2>
          <p>
            Group · {count} {count === 1 ? "member" : "members"}
          </p>
        </div>

        <div className="gi-acts">
          <button type="button" onClick={() => copy(link, "Invite link")}>
            <Icon name="copy" />
            Copy link
          </button>
          <a href={`https://wa.me/?text=${encodeURIComponent(`Join my circle "${circle.name}" on Banter Markets: ${link}`)}`} target="_blank" rel="noopener noreferrer">
            <Icon name="share" />
            WhatsApp
          </a>
          <button type="button" aria-pressed={find !== null} onClick={() => setFind(find === null ? "" : null)}>
            <Icon name="search" />
            Search
          </button>
        </div>

        {isOwner && (
          <div className="gi-set">
            <Icon name="chat" />
            <span className="grow">
              <b>BanterAI joins in</b>
              <p>Suggests a market when friends argue. Tagging @BanterAI always works.</p>
            </span>
            <Toggle on={circle.agentListens} onChange={setListens} label="BanterAI joins in" />
          </div>
        )}

        <h3 className="gi-h">
          {count} {count === 1 ? "member" : "members"}
        </h3>
        {find !== null && (
          <label className="gi-find">
            <Icon name="search" size={16} />
            <input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Search members" aria-label="Search members" autoComplete="off" autoFocus />
          </label>
        )}
        <ul className="gi-list">
          {shown.map((m) => (
            <li key={m.id}>
              <Avatar handle={m.handle} size={40} />
              <span className="grow">
                <b>{m.id === me.data?.user.id ? "You" : `@${m.handle}`}</b>
                {m.id === me.data?.user.id && <small>@{m.handle}</small>}
              </span>
              {m.role === "owner" ? (
                <span className="owner-tag">Owner</span>
              ) : (
                isOwner && (
                  <button className="gi-remove" type="button" aria-label={`Remove @${m.handle}`} onClick={() => setConfirm({ kind: "remove", member: m })}>
                    Remove
                  </button>
                )
              )}
            </li>
          ))}
        </ul>
        {q && !matching.length && <p className="gi-none">No member called "{find!.trim()}".</p>}
        {!q && !all && matching.length > FIRST && (
          <button className="gi-more" type="button" onClick={() => setAll(true)}>
            View all ({matching.length - FIRST} more)
          </button>
        )}

        <button className="gi-leave" type="button" onClick={() => setConfirm({ kind: "leave" })}>
          <Icon name="out" />
          Leave group
        </button>
      </Panel>

      <Sheet open={open && !!confirm} onClose={() => setConfirm(null)} labelledBy="info-confirm">
        {confirm && (
          <>
            <div className="mk-q" id="info-confirm" style={{ fontSize: 20, marginTop: 0 }}>
              {confirm.kind === "leave" ? `Leave ${circle.name}?` : `Remove @${confirm.member.handle}?`}
            </div>
            <p className="muted" style={{ fontSize: 13.5, marginTop: 4 }}>
              {confirm.kind === "leave"
                ? `You'll stop seeing this chat. Positions you already hold still pay out.${isOwner ? " The longest-standing member becomes the owner." : ""}`
                : "They'll stop seeing this chat, and the invite link changes so the old one can't let them back in. Positions they already hold still pay out."}
            </p>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginTop: 18 }}>
              <button className="btn ghost" type="button" onClick={() => setConfirm(null)} disabled={busy}>
                Cancel
              </button>
              <button className="btn primary" type="button" disabled={busy} onClick={() => (confirm.kind === "leave" ? leave() : remove(confirm.member))}>
                {confirm.kind === "leave" ? "Leave" : "Remove"}
              </button>
            </div>
          </>
        )}
      </Sheet>
    </>
  );
}
