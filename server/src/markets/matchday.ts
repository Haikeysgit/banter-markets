// Matchday: public markets everyone can bet on, opened each morning (06:00 UTC) for Premier League
// and Champions League matches in the next 36 hours: who wins, and for Premier League matches
// whether each side's top scorer this season scores. Markets are built by the same drafting as
// BanterAI's, so the rules, sources and closing times match circle markets exactly.
import { and, eq, isNull, sql } from "drizzle-orm";

import type { ParsedClaim } from "../agent/claim.js";
import { draftMarket, type DraftDeps } from "../agent/draft.js";
import type { Db } from "../db/client.js";
import { markets } from "../db/schema.js";
import { canonicalJson } from "../resolver/evidence.js";
import type { MarketSubject, MatchSubject } from "../resolver/rules.js";
import type { Hub } from "../stream/hub.js";
import { insertDraft, view, type MarketsChain } from "./service.js";

export const MATCHDAY_LEAGUES = ["eng.1", "uefa.champions"];
const WINDOW_MS = 36 * 3_600_000;

export type MatchdayDeps = {
  db: Db;
  hub: Hub;
  chain: Pick<MarketsChain, "createMarket">;
  draft: DraftDeps;
  /** The team's top scorer this season (Premier League, from FPL), or undefined. */
  topScorer: (teamKey: string) => Promise<string | undefined>;
  now: () => Date;
  log?: (msg: string, err?: unknown) => void;
};

/** Open today's Matchday markets. Returns how many were created; already-open ones are skipped. */
export async function runMatchday(d: MatchdayDeps): Promise<number> {
  const log = d.log ?? ((m: string, e?: unknown) => console.error(m, e ?? ""));
  const now = d.now();
  const fixtures = (await d.draft.espn.getFixtures(now, new Date(now.getTime() + WINDOW_MS))).filter(
    (f) => MATCHDAY_LEAGUES.includes(f.league) && f.status === "scheduled" && f.kickoffUtc > now,
  );
  let created = 0;
  for (const f of fixtures) {
    const claims: ParsedClaim[] = [{ kind: "team_win", team: f.home.name, opponent: f.away.name }];
    if (f.league === "eng.1") {
      for (const side of [f.home, f.away]) {
        const name = await d.topScorer(side.key).catch(() => undefined);
        if (name) claims.push({ kind: "player_stat", player: name, team: side.name, stat: "goals", op: "gte", n: 1 });
      }
    }
    const existing = await d.db
      .select({ subject: markets.subject })
      .from(markets)
      .where(and(isNull(markets.circleId), sql`${markets.subject}->'fixture'->>'key' = ${f.key}`));
    const have = new Set(existing.map((m) => canonicalJson((m.subject as MarketSubject).spec)));

    for (const claim of claims) {
      const out = await draftMarket(claim, { userTz: "UTC", nowUtc: now, circleId: null, creatorId: null, matchday: true }, d.draft);
      if (!("draft" in out)) continue; // e.g. a player the data can't place: skip, never guess
      const spec = (out.draft.subject as MarketSubject).spec;
      if ((out.draft.subject as MatchSubject).fixture.key !== f.key || have.has(canonicalJson(spec))) continue;
      const m = await insertDraft(d.db, out.draft);
      try {
        const tx = await d.chain.createMarket({ onchainId: m.onchainId, closeTs: Math.floor(m.closeAt.getTime() / 1000), liquidity: m.liquidity, p0Bps: m.p0Bps, metaHash: m.metaHash });
        const [live] = await d.db.update(markets).set({ status: "open", createdTx: tx }).where(eq(markets.id, m.id)).returning();
        d.hub.publish("global", { type: "market", data: view(live) });
        have.add(canonicalJson(spec));
        created++;
      } catch (e) {
        // Nothing half-made: the next run tries again.
        await d.db.delete(markets).where(eq(markets.id, m.id));
        log(`matchday: couldn't open ${f.key} ${spec.kind}`, e);
      }
    }
  }
  return created;
}
