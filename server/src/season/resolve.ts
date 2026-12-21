// Settling season-long markets (season/model.ts decides; this does the on-chain steps).
//
// - Checked once an hour while open, and after the close.
// - The table makes it certain before the end: close betting now, then settle.
// - The Champions League: once the side is in the final, betting closes at its kickoff; knocked
//   out settles NO at once; winning the final settles YES.
// - No answer 72 hours after the close: void, everyone refunded (the contract allows the same).
import { eq } from "drizzle-orm";

import type { Db } from "../db/client.js";
import { markets } from "../db/schema.js";
import { canonicalJson, evidenceFor, sha256Hex, type Reading } from "../resolver/evidence.js";
import type { SeasonSubject } from "../resolver/rules.js";
import { UCL } from "./espnSeason.js";
import { RELEGATION_PLACES, decideCup, decideLeague, type CupStatus, type Fixturette, type TableRow } from "./model.js";

export const SEASON_CHECK_MS = 60 * 60_000;
const VOID_AFTER_MS = 72 * 60 * 60_000;
/** Closing "now" sets the close a minute back, so the chain's clock is surely past it. */
const CLOSE_MARGIN_S = 60;

export type SeasonResolverSource = {
  table(league: string): Promise<TableRow[]>;
  remaining(league: string): Promise<Fixturette[]>;
  cupStatus(teamKey: string): Promise<CupStatus | undefined>;
  finalKickoff(teamKey: string): Promise<Date | undefined>;
};

type Market = typeof markets.$inferSelect;
export type SeasonSettleDeps = {
  db: Db;
  season: SeasonResolverSource;
  setClose(onchainId: Buffer, closeTs: number): Promise<string>;
  record(m: Market, ev: ReturnType<typeof evidenceFor>): Promise<boolean>;
  log: (msg: string, err?: unknown) => void;
};

async function moveClose(d: SeasonSettleDeps, m: Market, closeTs: number): Promise<boolean> {
  try {
    await d.setClose(m.onchainId, closeTs);
  } catch (e) {
    d.log(`couldn't move the close of market ${m.id}; will retry`, e);
    return false;
  }
  await d.db.update(markets).set({ closeAt: new Date(closeTs * 1000) }).where(eq(markets.id, m.id));
  m.closeAt = new Date(closeTs * 1000);
  return true;
}

export async function checkSeasonMarket(d: SeasonSettleDeps, m: Market, now: Date): Promise<void> {
  if (m.resolverCheckedAt && now.getTime() - m.resolverCheckedAt.getTime() < SEASON_CHECK_MS) return;
  const { spec } = m.subject as SeasonSubject;

  let verdict: "yes" | "no" | "unknown";
  let snapshot: unknown;
  try {
    if (spec.league === UCL) {
      const status = await d.season.cupStatus(spec.teamKey);
      verdict = status ? decideCup(status) : "unknown";
      snapshot = { status };
      if (verdict === "unknown") {
        const final = await d.season.finalKickoff(spec.teamKey);
        if (final && final.getTime() < m.closeAt.getTime() && final.getTime() > now.getTime()) await moveClose(d, m, Math.floor(final.getTime() / 1000));
      }
    } else {
      const table = await d.season.table(spec.league);
      const remaining = await d.season.remaining(spec.league);
      verdict = decideLeague(spec, table, remaining, { relegation: RELEGATION_PLACES[spec.league] ?? 3 });
      snapshot = { table, remaining };
    }
  } catch (e) {
    d.log(`season data failed for market ${m.id}`, e);
    return;
  }
  await d.db.update(markets).set({ resolverCheckedAt: now }).where(eq(markets.id, m.id));

  const expired = now.getTime() >= m.closeAt.getTime() + VOID_AFTER_MS;
  const outcome = verdict !== "unknown" ? verdict : expired ? "void" : undefined;
  if (!outcome) return;
  // Settling before the close: stop betting first, so nobody bets on a known answer.
  if (m.closeAt.getTime() > now.getTime() && !(await moveClose(d, m, Math.floor(now.getTime() / 1000) - CLOSE_MARGIN_S))) return;
  const reading: Reading = { source: "espn", providerId: `${spec.league}:${spec.teamKey}`, outcome: verdict, responseSha256: sha256Hex(canonicalJson(snapshot)) };
  await d.record(m, evidenceFor(outcome, [reading], now));
}
