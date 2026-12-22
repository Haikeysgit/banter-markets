// "Replay a finished match" (spec, Judge demo kit): a market on a real past Premier League match,
// labeled historical replay. Betting stays open for about 45 seconds, then it settles from the recorded
// ESPN and Fantasy Premier League responses (both must agree, as in live settlement) and pays out on
// Stellar testnet, so a judge sees the whole loop in about two minutes.
import { and, eq, gt, isNotNull, isNull, lte, ne, or } from "drizzle-orm";

import { HttpError } from "../accounts/service.js";
import { CIRCLE_LIQUIDITY } from "../agent/draft.js";
import { winnersOf } from "../agent/behaviors.js";
import * as persona from "../agent/persona.js";
import { postAgentMessage } from "../circles/service.js";
import { markets } from "../db/schema.js";
import { EspnProvider } from "../football/espn.js";
import { FplProvider } from "../football/fpl.js";
import { replayFetch } from "../football/replayProvider.js";
import type { Fixture } from "../football/types.js";
import { insertDraft, isReplay } from "../markets/service.js";
import { livePrice } from "../pricing/sources.js";
import { canonicalJson, evidenceFor, sha256Hex, type Reading } from "../resolver/evidence.js";
import { settle, type MarketSpec, type MatchSubject } from "../resolver/rules.js";
import { payOne, recordResolution, scoreLine, type ResolverDeps } from "../resolver/worker.js";
import { joinDemo, type DemoDeps } from "./seed.js";

export const REPLAY_WINDOW_MS = 45_000;
/** Opening the market on Stellar takes a few seconds: don't take them out of the betting time. */
const OPENING_MS = 8_000;
/** One still not open after this never will be: the server stopped on it. Later judges move on. */
const STUCK_OPENING_MS = 2 * 60_000;
/** The same for one that closed and never paid out. The settling job keeps trying it. */
const STUCK_SETTLING_MS = 5 * 60_000;
const RECORDED = [new Date("2026-12-05T00:00:00Z"), new Date("2026-12-14T23:59:59Z")] as const;

const providers = (dir: string) => {
  const f = replayFetch(dir);
  return { espn: new EspnProvider(f, ["eng.1"]), fpl: new FplProvider(f) };
};

type Pair = { espn: Fixture; fpl: Fixture };

/** Recorded finished Premier League matches that both sources have. */
async function recordedMatches(dir: string): Promise<Pair[]> {
  const p = providers(dir);
  const fpl = await p.fpl.getFixtures(...RECORDED);
  return (await p.espn.getFixtures(...RECORDED))
    .filter((f) => f.status === "finished")
    .flatMap((e) => {
      const twin = fpl.find((x) => x.key === e.key);
      return twin ? [{ espn: e, fpl: twin }] : [];
    });
}

const replays = (circleId: string) => and(eq(markets.circleId, circleId), isReplay);
const starting = new Set<string>();
const BUSY = "A replay is already running. Pick a side before it closes.";

export async function startReplay(d: DemoDeps, user: { id: string }): Promise<{ marketId: string }> {
  const { circleId } = await joinDemo(d, user);
  if (starting.has(circleId)) throw new HttpError(409, BUSY);
  starting.add(circleId);
  try {
    return await openReplay(d, user, circleId);
  } finally {
    starting.delete(circleId);
  }
}

async function openReplay(d: DemoDeps, user: { id: string }, circleId: string): Promise<{ marketId: string }> {
  const now = d.now();
  const ago = (ms: number) => new Date(now.getTime() - ms);
  const [running] = await d.db
    .select({ id: markets.id })
    .from(markets)
    .where(
      and(
        replays(circleId),
        isNull(markets.paidOutAt),
        or(and(eq(markets.status, "draft"), gt(markets.createdAt, ago(STUCK_OPENING_MS))), and(ne(markets.status, "draft"), gt(markets.closeAt, ago(STUCK_SETTLING_MS)))),
      ),
    );
  if (running) throw new HttpError(409, BUSY);
  const all = await recordedMatches(d.replayDir);
  if (!all.length) throw new HttpError(503, "No recorded matches are available for a replay.");
  const done = (await d.db.select({ id: markets.id }).from(markets).where(replays(circleId))).length;
  const { espn: f, fpl } = all[done % all.length];
  const spec: MarketSpec = { kind: "team_win", teamKey: f.home.key };
  const played = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(f.kickoffUtc);
  const subject: MatchSubject & { replay: true; peek?: string } = {
    fixture: { key: f.key, league: f.league, providerIds: { espn: f.providerIds.espn, fpl: fpl.providerIds.fpl }, kickoffUtc: f.kickoffUtc.toISOString() },
    spec,
    replay: true,
    peek: scoreLine(f), // the card can show it, so a judge can be sure of seeing a win paid
  };
  const m = await insertDraft(d.db, {
    circleId,
    creatorId: user.id,
    question: `Historical replay: Will ${f.home.name} beat ${f.away.name}?`,
    kind: spec.kind,
    subject,
    ruleText: `A replay of the real match played ${played}, settled from the recorded ESPN and Fantasy Premier League results. YES if ${f.home.name} won in 90 minutes plus stoppage; a draw is NO. The market closes about 45 seconds after it opens, then it settles and pays out on Stellar testnet.`,
    sourceMode: "dual",
    closeAt: new Date(now.getTime() + REPLAY_WINDOW_MS + OPENING_MS),
    liquidity: CIRCLE_LIQUIDITY,
    p0Bps: await livePrice(providers(d.replayDir).espn)(spec, f), // the match's own price, recorded from before kickoff
  });
  try {
    const tx = await d.chain.createMarket({ onchainId: m.onchainId, closeTs: Math.floor(m.closeAt.getTime() / 1000), liquidity: m.liquidity, p0Bps: m.p0Bps, metaHash: m.metaHash });
    await d.db.update(markets).set({ status: "open", createdTx: tx }).where(eq(markets.id, m.id));
  } catch (e) {
    await d.db.delete(markets).where(eq(markets.id, m.id));
    throw new HttpError(502, "Couldn't open the replay on Stellar. Try again.");
  }
  await postAgentMessage(d.db, d.hub, circleId, m.question, d.now(), m.id);
  await postAgentMessage(d.db, d.hub, circleId, persona.replayOpen(played, Math.max(1, Math.round((m.closeAt.getTime() - d.now().getTime()) / 1000))), d.now());
  return { marketId: m.id };
}

let settling = false;

/** Settle and pay every replay whose betting window has closed. Returns how many settled. */
export async function settleDueReplays(d: DemoDeps): Promise<number> {
  if (settling) return 0; // the last pass is still waiting on the chain
  settling = true;
  try {
    return await settleReplays(d);
  } finally {
    settling = false;
  }
}

async function settleReplays(d: DemoDeps): Promise<number> {
  const now = d.now();
  const due = await d.db
    .select()
    .from(markets)
    .where(and(isReplay, isNull(markets.evidence), eq(markets.status, "open"), lte(markets.closeAt, now)));
  const p = providers(d.replayDir);
  const rd: ResolverDeps = { db: d.db, chain: d.resolver, providers: p, houseAddress: d.houseAddress, now: d.now, log: d.log };
  let settled = 0;
  for (const m of due) {
    if (!m.nudgedAt) {
      await postAgentMessage(d.db, d.hub, m.circleId!, persona.REPLAY_CLOSED, d.now());
      await d.db.update(markets).set({ nudgedAt: now }).where(eq(markets.id, m.id));
    }
    const subject = m.subject as MatchSubject; // replays are always one recorded match
    const readings: Reading[] = [];
    for (const source of ["espn", "fpl"] as const) {
      const pid = subject.fixture.providerIds[source]!;
      const fixture = await p[source].getFixture(pid);
      const data = fixture ? await p[source].getMatchStats(pid) : null;
      readings.push({ source, providerId: pid, outcome: fixture ? settle(subject.spec, fixture, data) : "unknown", responseSha256: sha256Hex(canonicalJson({ fixture, data })) });
    }
    const outcome = readings[0].outcome;
    if (outcome === "unknown" || readings.some((r) => r.outcome !== outcome)) continue;
    if (!(await recordResolution(rd, m, evidenceFor(outcome, readings, now), (m.subject as { peek?: string }).peek))) continue;
    const [fresh] = await d.db.select().from(markets).where(eq(markets.id, m.id));
    await payOne(rd, fresh, now);
    settled++;
  }
  await announceReplays(d, p);
  return settled;
}

/** The result, the real score and who was paid, once the money has gone out. */
async function announceReplays(d: DemoDeps, p: ReturnType<typeof providers>) {
  const paid = await d.db
    .select()
    .from(markets)
    .where(and(isReplay, isNotNull(markets.evidence), isNotNull(markets.paidOutAt), isNull(markets.announcedAt)));
  for (const m of paid) {
    const { outcome } = m.evidence as { outcome: "yes" | "no" | "void" };
    if (outcome === "void") {
      await postAgentMessage(d.db, d.hub, m.circleId!, persona.announce(m.question, "void", []), d.now());
      await d.db.update(markets).set({ announcedAt: d.now() }).where(eq(markets.id, m.id));
      continue;
    }
    const f = await p.espn.getFixture((m.subject as MatchSubject).fixture.providerIds.espn!);
    const score = f?.score90 ? `${f.home.name} ${f.score90.home}-${f.score90.away} ${f.away.name}` : outcome.toUpperCase();
    await postAgentMessage(d.db, d.hub, m.circleId!, persona.replayResult(score, outcome, await winnersOf(d.db, m.id, outcome)), d.now());
    await d.db.update(markets).set({ announcedAt: d.now() }).where(eq(markets.id, m.id));
  }
}
