import { useState } from "react";

import { Avatar } from "../components";
import { useBoard, useCircles, useMe } from "../lib/data";
import { formatUsd } from "../lib/money";

const signed = (pnl: string) => {
  const v = BigInt(pnl);
  const whole = formatUsd(v < 0n ? -v : v).replace(/\.\d\d$/, "");
  return v < 0n ? `−${whole}` : `+${whole}`;
};

/** Best callers by profit, from settled markets only (computed by the app). */
export function Leaderboard() {
  const me = useMe();
  const circles = useCircles();
  const [period, setPeriod] = useState<"week" | "all">("week");
  const [circleId, setCircleId] = useState("");
  const board = useBoard(circleId, period);
  const rows = board.data ?? [];
  const you = (h: string) => (h === me.data?.user.handle ? `@${h} (you)` : `@${h}`);
  return (
    <section className="screen on" data-screen="leaderboard">
      <div className="bar">
        <div className="grow">
          <h1>Leaderboard</h1>
          <p>Best callers {period === "week" ? "this week" : "of all time"} · by profit</p>
        </div>
      </div>
      <div className="filters" role="tablist">
        <button type="button" role="tab" aria-selected={period === "week" && !circleId} className={period === "week" && !circleId ? "on" : ""} onClick={() => (setPeriod("week"), setCircleId(""))}>
          This week
        </button>
        <button type="button" role="tab" aria-selected={period === "all" && !circleId} className={period === "all" && !circleId ? "on" : ""} onClick={() => (setPeriod("all"), setCircleId(""))}>
          All time
        </button>
        {circles.data?.map((c) => (
          <button key={c.id} type="button" role="tab" aria-selected={circleId === c.id} className={circleId === c.id ? "on" : ""} onClick={() => (setPeriod("all"), setCircleId(c.id))}>
            {c.name}
          </button>
        ))}
      </div>
      <div className="pad">
        {board.isLoading ? (
          <p className="muted">Loading…</p>
        ) : rows.length === 0 ? (
          <div className="card empty">
            <b>No settled markets yet</b>
            <p>Callers show up here once their markets settle after full time.</p>
          </div>
        ) : (
          <>
            <div className="podium">
              {[1, 0, 2].map((i) =>
                rows[i] ? (
                  <div className={`card pod${i === 0 ? " first" : ""}`} key={rows[i].userId}>
                    <Avatar handle={rows[i].handle} />
                    <span className="place">{["1st", "2nd", "3rd"][i]}</span>
                    <b>{you(rows[i].handle)}</b>
                    <small>
                      {rows[i].correct} of {rows[i].calls} · {signed(rows[i].pnl)}
                    </small>
                  </div>
                ) : null,
              )}
            </div>
            {rows.length > 3 && (
              <div className="card list" style={{ marginTop: 14 }}>
                {rows.slice(3).map((r, i) => (
                  <div className="li" key={r.userId}>
                    <span className="rank">{String(i + 4).padStart(2, "0")}</span>
                    <Avatar handle={r.handle} />
                    <span className="grow">
                      <b>{you(r.handle)}</b>
                    </span>
                    <span className="rec">
                      <b>
                        {r.correct} of {r.calls}
                      </b>
                      <small className="p" style={BigInt(r.pnl) < 0n ? { color: "var(--no)" } : undefined}>
                        {signed(r.pnl)}
                      </small>
                    </span>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
        <p className="muted" style={{ fontSize: 12, marginTop: 12 }}>
          Records are computed by the app from settled markets. Voided markets don't count.
        </p>
      </div>
    </section>
  );
}
