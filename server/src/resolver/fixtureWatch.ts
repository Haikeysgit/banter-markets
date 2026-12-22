// Watches the matches behind open markets (every 10 minutes) for changes before kickoff.
// - Kickoff brought forward: move the market's close earlier on-chain, so nobody bets after the
//   real kickoff. The contract never moves close later; a later kickoff only moves when the
//   resolver starts looking.
// - Postponed or abandoned: close the market now and void it, so everyone is refunded.
import { and, eq, gt, isNull, sql } from "drizzle-orm";

import { markets } from "../db/schema.js";
import { isReplay } from "../markets/service.js";
import type { SourceId } from "../football/leagues.js";
import { canonicalJson, evidenceFor, sha256Hex } from "./evidence.js";
import { isSeasonSubject, type MarketSubject, type MatchSubject } from "./rules.js";
import { recordResolution, type ResolverDeps } from "./worker.js";

export const WATCH_EVERY_MS = 10 * 60_000;

const secs = (ms: number) => Math.floor(ms / 1000);

export async function watchFixtures(d: ResolverDeps) {
  const log = d.log ?? ((msg: string, err?: unknown) => console.error(msg, err ?? ""));
  const now = d.now();
  const open = await d.db
    .select()
    .from(markets)
    .where(and(eq(markets.status, "open"), isNull(markets.evidence), gt(markets.closeAt, now), sql`not ${isReplay}`));

  for (const m of open) {
    if (isSeasonSubject(m.subject as MarketSubject)) continue; // season markets have no one kickoff
    const subject = m.subject as MatchSubject;
    // ESPN covers every league; FPL only the Premier League.
    const source: SourceId = subject.fixture.providerIds.espn ? "espn" : "fpl";
    const provider = d.providers[source];
    const providerId = subject.fixture.providerIds[source];
    if (!provider || !providerId) continue;

    let f;
    try {
      f = await provider.getFixture(providerId);
    } catch (e) {
      log(`${source} lookup failed for ${providerId}`, e);
      continue;
    }
    if (!f) continue;

    if (f.status === "postponed" || f.status === "abandoned") {
      // The contract only accepts a result after close: close a minute in the past, then void.
      const closeTs = secs(now.getTime()) - 60;
      try {
        await d.chain.setClose(m.onchainId, closeTs);
      } catch (e) {
        log(`set_close failed for market ${m.id}`, e);
        continue;
      }
      await d.db.update(markets).set({ closeAt: new Date(closeTs * 1000) }).where(eq(markets.id, m.id));
      const reading = { source, providerId, outcome: "void" as const, responseSha256: sha256Hex(canonicalJson({ fixture: f })) };
      await recordResolution(d, m, evidenceFor("void", [reading], now));
      continue;
    }

    const kickoff = f.kickoffUtc.getTime();
    if (kickoff === Date.parse(subject.fixture.kickoffUtc)) continue;
    const earlier = secs(kickoff) < secs(m.closeAt.getTime());
    if (earlier) {
      try {
        await d.chain.setClose(m.onchainId, secs(kickoff));
      } catch (e) {
        log(`set_close failed for market ${m.id}`, e);
        continue;
      }
    }
    const moved: MatchSubject = { ...subject, fixture: { ...subject.fixture, kickoffUtc: f.kickoffUtc.toISOString() } };
    await d.db
      .update(markets)
      .set({ subject: moved, ...(earlier ? { closeAt: new Date(secs(kickoff) * 1000) } : {}) })
      .where(eq(markets.id, m.id));
  }
}
