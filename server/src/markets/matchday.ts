// Matchday: public markets everyone can bet on, opened each morning (06:00 UTC) for Premier League
// and Champions League matches in the next 36 hours: who wins, and for Premier League matches
// whether each side's top scorer this season scores. Markets are built by the same drafting as
// BanterAI's, so the rules, sources and closing times match circle markets exactly.
import { and, eq, gt, isNull, sql } from "drizzle-orm";

import type { ParsedClaim } from "../agent/claim.js";
import { draftMarket, type DraftDeps } from "../agent/draft.js";
import type { Db } from "../db/client.js";
import { markets } from "../db/schema.js";
import { canonicalJson } from "../resolver/evidence.js";
import type { MarketSubject, MatchSubject, SeasonSubject } from "../resolver/rules.js";
import type { Hub } from "../stream/hub.js";
import type { Fixture } from "../football/types.js";
import { insertDraft, view, type MarketDraft, type MarketsChain } from "./service.js";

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
      if (await openPublic(d, out.draft)) {
        have.add(canonicalJson(spec));
        created++;
      }
    }
  }
  return created;
}

/** Put one public market on-chain and announce it. False (and nothing left behind) if it failed. */
async function openPublic(d: MatchdayDeps, draft: MarketDraft): Promise<boolean> {
  const m = await insertDraft(d.db, draft);
  try {
    const tx = await d.chain.createMarket({ onchainId: m.onchainId, closeTs: Math.floor(m.closeAt.getTime() / 1000), liquidity: m.liquidity, p0Bps: m.p0Bps, metaHash: m.metaHash });
    const [live] = await d.db.update(markets).set({ status: "open", createdTx: tx }).where(eq(markets.id, m.id)).returning();
    d.hub.publish("global", { type: "market", data: view(live) });
    return true;
  } catch (e) {
    // Nothing half-made: the next run tries again.
    await d.db.delete(markets).where(eq(markets.id, m.id));
    (d.log ?? ((msg: string, err?: unknown) => console.error(msg, err ?? "")))(`matchday: couldn't open "${draft.question}"`, e);
    return false;
  }
}

/**
 * Keep one live public market of each kind (owner, 2026-12-22), so there is always a varied board
 * to bet on: a result, a scorer, over 2.5 goals, both teams to score, the title race, and whether
 * Manchester United go down (owner, 2026-12-22). Each match market
 * takes a different one from the coming week where it can. Returns how many were opened.
 */
export async function runFeatured(d: MatchdayDeps): Promise<number> {
  const now = d.now();
  const open = await d.db.select({ kind: markets.kind, subject: markets.subject }).from(markets).where(and(isNull(markets.circleId), eq(markets.status, "open"), gt(markets.closeAt, now)));
  const have = new Set(open.map((m) => m.kind));
  const fixtures = (await d.draft.espn.getFixtures(now, new Date(now.getTime() + 7 * 86_400_000)))
    .filter((f) => MATCHDAY_LEAGUES.includes(f.league) && f.status === "scheduled" && f.kickoffUtc.getTime() > now.getTime() + 3_600_000)
    .sort((a, b) => a.kickoffUtc.getTime() - b.kickoffUtc.getTime());

  type Make = (f: Fixture) => Promise<ParsedClaim | undefined>;
  const perMatch: [string, Make][] = [
    ["team_win", async (f) => ({ kind: "team_win", team: f.home.name, opponent: f.away.name })],
    ["player_stat", async (f) => {
      const name = f.league === "eng.1" ? await d.topScorer(f.home.key).catch(() => undefined) : undefined;
      return name ? { kind: "player_stat", player: name, team: f.home.name, stat: "goals", op: "gte", n: 1 } : undefined;
    }],
    ["total_goals", async (f) => ({ kind: "total_goals", team: f.home.name, opponent: f.away.name, op: "gte", n: 3 })],
    ["both_teams_score", async (f) => ({ kind: "both_teams_score", team: f.home.name, opponent: f.away.name })],
  ];
  const draft = (claim: ParsedClaim) => draftMarket(claim, { userTz: "UTC", nowUtc: now, circleId: null, creatorId: null, matchday: true }, d.draft);

  let created = 0;
  for (const [n, [kind, make]] of perMatch.entries()) {
    if (have.has(kind)) continue;
    // Start each kind at a different match, then go round until one works.
    for (let i = 0; i < Math.min(fixtures.length, 6); i++) {
      const f = fixtures[(n + i) % fixtures.length];
      const claim = await make(f);
      if (!claim) continue;
      const out = await draft(claim);
      if (!("draft" in out) || (out.draft.subject as MatchSubject).fixture.key !== f.key) continue;
      if (await openPublic(d, out.draft)) created++;
      break;
    }
  }
  const seasonLong = new Set(open.filter((m) => m.kind === "season").map((m) => (m.subject as SeasonSubject).spec.outcome));
  const leader = d.draft.season && (await d.draft.season.table("eng.1").catch(() => []))[0];
  if (leader) {
    const race: ParsedClaim[] = [
      { kind: "season", team: leader.name, outcome: "champion", competition: "Premier League" },
      { kind: "season", team: "Manchester United", outcome: "relegated", competition: "Premier League" },
    ];
    for (const claim of race) {
      if (seasonLong.has(claim.outcome!)) continue;
      const out = await draft(claim); // refused once the table has already decided it
      if ("draft" in out && (await openPublic(d, out.draft))) created++;
    }
  }
  return created;
}
