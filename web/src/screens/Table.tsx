import { useState } from "react";

import { Avatar, Panel } from "../components";
import { Icon } from "../icons";
import type { CallerRow } from "../lib/api";
import { useBoard, useMe } from "../lib/data";
import { formatUsd } from "../lib/money";

/** "+$71" or "−$9": whole dollars, always with its sign. */
export const signed = (pnl: string) => {
  const v = BigInt(pnl);
  const whole = formatUsd(v < 0n ? -v : v).replace(/\.\d\d$/, "");
  return v < 0n ? `−${whole}` : `+${whole}`;
};
const record = (r: CallerRow) => `${r.correct} of ${r.calls} right`;

/**
 * Who's calling it right, by profit from settled markets. A circle's table is seen only by its
 * members; the public one counts only Matchday markets, which are open to everyone anyway.
 */
export function Table({ open, onClose, circle }: { open: boolean; onClose: () => void; circle: { id: string; name: string } | null }) {
  const me = useMe();
  const [period, setPeriod] = useState<"week" | "all">("week");
  const board = useBoard(circle?.id ?? null, period, open);
  const rows = board.data ?? [];
  const mine = (r: CallerRow) => r.userId === me.data?.user.id;
  // Nobody is crowned for losing the least.
  const leader = rows[0] && BigInt(rows[0].pnl) > 0n ? rows[0] : undefined;
  const rest = leader ? rows.slice(1) : rows;
  return (
    <Panel open={open} onClose={onClose} title={circle ? `${circle.name} table` : "Matchday table"}>
      <div className="tb-period" role="group" aria-label="Period">
        {(["week", "all"] as const).map((p) => (
          <button key={p} type="button" aria-pressed={period === p} onClick={() => setPeriod(p)}>
            {p === "week" ? "This week" : "All time"}
          </button>
        ))}
      </div>

      {board.isLoading ? (
        <p className="muted">Loading…</p>
      ) : board.isError ? (
        <p className="err">Couldn't load the table. Close it and try again.</p>
      ) : (
        <>
          <div className="card inkcard tb-lead">
            {leader ? (
              <>
                <Avatar handle={leader.handle} size={60} />
                <span className="grow">
                  <b>{mine(leader) ? "You're on top" : `@${leader.handle}`}</b>
                  <small>{record(leader)}</small>
                </span>
                <span className="tb-won">{signed(leader.pnl)}</span>
              </>
            ) : (
              <>
                <span className="tb-cup">
                  <Icon name="trophy" size={26} />
                </span>
                <span className="grow">
                  <b>Top spot is open</b>
                  <small>{rows.length ? "Nobody is in profit yet." : period === "week" ? "Nothing has settled this week." : "Nothing has settled yet."}</small>
                </span>
              </>
            )}
          </div>

          {rest.length > 0 && (
            <ol className="tb-list" start={leader ? 2 : 1}>
              {rest.map((r, i) => (
                <li key={r.userId} className={mine(r) ? "you" : undefined}>
                  {leader && <span className="rank">{i + 2}</span>}
                  <Avatar handle={r.handle} size={36} />
                  <span className="grow">
                    <b>{mine(r) ? "You" : `@${r.handle}`}</b>
                    <small>{record(r)}</small>
                  </span>
                  <span className={BigInt(r.pnl) < 0n ? "tb-pnl down" : "tb-pnl"}>{signed(r.pnl)}</span>
                </li>
              ))}
            </ol>
          )}
          <p className="tb-note">{circle ? "Only members of this circle see this table. " : "Counts public Matchday markets only, never bets made inside a circle. "}Refunded markets don't count.</p>
        </>
      )}
    </Panel>
  );
}
