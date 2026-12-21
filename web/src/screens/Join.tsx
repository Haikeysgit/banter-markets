import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, Navigate, useNavigate, useParams } from "react-router";

import { ApiError, api } from "../lib/api";
import { keys, useMe } from "../lib/data";

/** An invite link: sign in (or up) first, then join and open the circle. */
export function Join() {
  const { code = "" } = useParams();
  const me = useMe();
  const nav = useNavigate();
  const qc = useQueryClient();
  const [err, setErr] = useState<string | null>(null);
  const tried = useRef(false);

  useEffect(() => {
    if (!me.data || tried.current) return;
    tried.current = true;
    api<{ id: string }>("/circles/join", { body: { inviteCode: code } })
      .then(async (c) => {
        await qc.invalidateQueries({ queryKey: keys.circles });
        nav(`/c/${c.id}`, { replace: true });
      })
      .catch((e) => setErr(e instanceof ApiError ? e.message : "Couldn't join. Check the link and try again."));
  }, [me.data]); // eslint-disable-line react-hooks/exhaustive-deps

  if (me.isLoading) return null;
  if (!me.data) return <Navigate to={`/start?next=${encodeURIComponent(`/join/${code}`)}`} replace />;
  return (
    <div className="err-page">
      {err ? (
        <>
          <b>{err}</b>
          <p className="muted" style={{ marginTop: 8 }}>
            <Link to="/circles">Go to your circles</Link>
          </p>
        </>
      ) : (
        <p className="muted">Joining…</p>
      )}
    </div>
  );
}
