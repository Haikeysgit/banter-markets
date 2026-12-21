import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "react-router";

import { Avatar, Sheet, Toggle, copy, toast } from "../components";
import { Icon } from "../icons";
import { ApiError, api, type CircleSummary, type Member } from "../lib/api";
import { keys, useMe, useMembers } from "../lib/data";
import { inviteLink } from "./Circles";

type Confirm = { kind: "leave" } | { kind: "remove"; member: Member } | null;

/** Group info, like WhatsApp (owner, 2026-12-21): who's in, the invite link, settings, leave. */
export function GroupInfo({ open, onClose, circle }: { open: boolean; onClose: () => void; circle: CircleSummary }) {
  const me = useMe();
  const members = useMembers(circle.id);
  const qc = useQueryClient();
  const nav = useNavigate();
  const [confirm, setConfirm] = useState<Confirm>(null);
  const [busy, setBusy] = useState(false);
  const isOwner = circle.ownerId === me.data?.user.id;
  const link = inviteLink(circle.inviteCode);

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

  const close = () => {
    setConfirm(null);
    onClose();
  };

  return (
    <Sheet open={open} onClose={close} labelledBy="info-title">
      {confirm ? (
        <>
          <div className="mk-q" id="info-title" style={{ fontSize: 20, marginTop: 0 }}>
            {confirm.kind === "leave" ? `Leave ${circle.name}?` : `Remove @${confirm.member.handle}?`}
          </div>
          <p className="muted" style={{ fontSize: 13.5, marginTop: 4 }}>
            {confirm.kind === "leave"
              ? `You'll stop seeing this chat. Bets you already placed still pay out.${isOwner ? " The longest-standing member becomes the owner." : ""}`
              : "They'll stop seeing this chat. Bets they already placed still pay out."}
          </p>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginTop: 18 }}>
            <button className="btn ghost" type="button" onClick={() => setConfirm(null)} disabled={busy}>
              Cancel
            </button>
            <button
              className="btn primary"
              type="button"
              disabled={busy}
              onClick={() =>
                confirm.kind === "leave"
                  ? act(
                      () => api(`/circles/${circle.id}/leave`, { body: {} }),
                      () => {
                        qc.invalidateQueries({ queryKey: keys.circles });
                        nav("/circles", { replace: true });
                      },
                    )
                  : act(
                      () => api(`/circles/${circle.id}/members/${confirm.member.id}`, { method: "DELETE" }),
                      () => qc.invalidateQueries({ queryKey: keys.members(circle.id) }),
                    )
              }
            >
              {confirm.kind === "leave" ? "Leave" : "Remove"}
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="mk-q" id="info-title" style={{ fontSize: 20, marginTop: 0 }}>
            {circle.name}
          </div>
          <p className="muted" style={{ fontSize: 13, marginTop: 2 }}>
            {members.data?.length ?? circle.members} of 50 members · invite link only
          </p>

          <div className="h2">Invite link</div>
          <div className="addr-box">{link}</div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginTop: 10 }}>
            <button className="btn ghost" type="button" onClick={() => copy(link, "Invite link")}>
              <Icon name="copy" />
              Copy link
            </button>
            <a className="btn ghost" href={`https://wa.me/?text=${encodeURIComponent(`Join my circle "${circle.name}" on Banter Markets: ${link}`)}`} target="_blank" rel="noopener noreferrer">
              <Icon name="share" />
              Share
            </a>
          </div>

          <div className="h2">Members</div>
          <div>
            {members.data?.map((m) => (
              <div className="member" key={m.id}>
                <Avatar handle={m.handle} />
                <span className="grow">
                  <b>@{m.handle}</b>
                  {m.id === me.data?.user.id && <span className="muted"> (you)</span>}
                </span>
                {m.role === "owner" ? (
                  <span className="owner-tag">Owner</span>
                ) : (
                  isOwner && (
                    <button className="btn ghost" style={{ height: 32, padding: "0 10px", fontSize: 12.5 }} type="button" onClick={() => setConfirm({ kind: "remove", member: m })}>
                      Remove
                    </button>
                  )
                )}
              </div>
            ))}
          </div>

          {isOwner && (
            <div className="set" style={{ padding: "14px 0 0", border: 0 }}>
              <Icon name="chat" />
              <span className="grow">
                <b>BanterAI listens to arguments</b>
                <p>Suggests markets when friends disagree. Tagging @BanterAI always works.</p>
              </span>
              <Toggle on={circle.agentListens} onChange={setListens} label="BanterAI listens to arguments" />
            </div>
          )}

          <button className="btn ghost block logout" style={{ marginTop: 18 }} type="button" onClick={() => setConfirm({ kind: "leave" })}>
            <Icon name="out" />
            Leave circle
          </button>
        </>
      )}
    </Sheet>
  );
}
