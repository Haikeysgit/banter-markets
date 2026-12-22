import { useState } from "react";

import { MarketCard } from "../components";
import { Icon } from "../icons";
import type { MarketCard as Card } from "../lib/api";
import { useMatchday } from "../lib/data";
import { BetSheet } from "./BetSheet";
import { Table } from "./Table";

const FILTERS = ["All", "Premier League", "Champions League", "Settled"] as const;
const settled = (m: Card) => m.status === "resolved_yes" || m.status === "resolved_no" || m.status === "void";

/** Public markets anyone can bet on, grouped by match. */
export function Matchday() {
  const md = useMatchday();
  const [table, setTable] = useState(false);
  const [f, setF] = useState<(typeof FILTERS)[number]>("All");
  const [bet, setBet] = useState<{ market: Card; side: "yes" | "no" } | null>(null);
  const list = (md.data ?? []).filter((m) => (f === "Settled" ? settled(m) : !settled(m) && (f === "All" || (m.match ?? m.season)?.league === f)));
  const groups = new Map<string, Card[]>();
  for (const m of list) {
    const k = m.match ? `${m.match.home} v ${m.match.away} · ${m.match.league}` : m.season ? `Season-long · ${m.season.league} ${m.season.label}` : "Other";
    groups.set(k, [...(groups.get(k) ?? []), m]);
  }
  return (
    <section className="screen on" data-screen="matchday">
      <div className="bar">
        <div className="grow">
          <h1>Matchday</h1>
          <p>Public markets · open to everyone</p>
        </div>
        <button className="tb-open" type="button" onClick={() => setTable(true)}>
          <Icon name="trophy" size={16} />
          Table
        </button>
      </div>
      <div className="filters" role="tablist">
        {FILTERS.map((x) => (
          <button key={x} type="button" role="tab" aria-selected={f === x} className={f === x ? "on" : ""} onClick={() => setF(x)}>
            {x}
          </button>
        ))}
      </div>
      <div className="pad">
        {md.isLoading ? (
          <p className="muted">Loading…</p>
        ) : groups.size ? (
          [...groups].map(([title, ms]) => (
            <div key={title}>
              <div className="fixture">{title}</div>
              <div className="stack">
                {ms.map((m) => (
                  <MarketCard key={m.id} m={m} onBet={(side) => setBet({ market: m, side })} />
                ))}
              </div>
            </div>
          ))
        ) : (
          <div className="card empty">
            <b>{f === "Settled" ? "Nothing settled today" : "No public markets right now"}</b>
            <p>{f === "Settled" ? "Markets land here with their results and payouts after full time." : "Matchday opens markets each morning for Premier League and Champions League games in the next day and a half."}</p>
          </div>
        )}
      </div>
      <Table open={table} onClose={() => setTable(false)} circle={null} />
      <BetSheet bet={bet} onClose={() => setBet(null)} />
    </section>
  );
}
