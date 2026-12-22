import type { MarketCard } from "./api";

/** The public markets Home leads with: a scorer, then the relegation argument, then what's next to kick off. */
export function homePicks(all: MarketCard[], n = 2): MarketCard[] {
  const open = all.filter((m) => m.status === "open");
  const lead = [open.find((m) => m.kind === "player_stat"), open.find((m) => m.kind === "season" && /relegated/i.test(m.question))].filter((m) => m !== undefined);
  return [...lead, ...open.filter((m) => !lead.includes(m))].slice(0, n);
}
