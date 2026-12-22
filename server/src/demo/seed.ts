// The judge demo circle (spec, "Judge demo kit"): five friends labeled DEMO, a little chat history
// and three live markets on real upcoming matches, so a judge lands somewhere with life in it.
// Everything is created once and reused; the friends' wallets are real testnet smart accounts whose
// keys are derived from the server's own secret, so nothing new has to be stored.
import { Keypair } from "@stellar/stellar-sdk";
import { and, eq, gt, like } from "drizzle-orm";
import { createHash } from "node:crypto";

import type { ParsedClaim } from "../agent/claim.js";
import { draftMarket, type DraftDeps } from "../agent/draft.js";
import type { Chain } from "../accounts/service.js";
import { postAgentMessage } from "../circles/service.js";
import type { Db } from "../db/client.js";
import { circleMembers, circles, markets, messages, users } from "../db/schema.js";
import { insertDraft, type MarketsChain } from "../markets/service.js";
import type { ResolverChain } from "../resolver/worker.js";
import type { Hub } from "../stream/hub.js";

export type DemoDeps = {
  db: Db;
  hub: Hub;
  chain: MarketsChain;
  accounts: Chain;
  resolver: ResolverChain;
  houseAddress: string;
  draft: DraftDeps;
  /** Recorded ESPN and FPL responses for historical replays (fixtures/replay). */
  replayDir: string;
  /** A server secret the demo friends' keys are derived from. */
  seed: string;
  now: () => Date;
  log?: (msg: string, err?: unknown) => void;
};

export const DEMO_CIRCLE = "Yaba Ballers";
export const DEMO_FRIENDS = [{ handle: "tunde_demo" }, { handle: "ada_demo" }, { handle: "kemi_demo" }, { handle: "seyi_demo" }, { handle: "fola_demo" }];
const FRIEND_FLOAT = 5_000n * 10_000_000n;

const WELCOME = "Tag me with a claim and I'll turn it into a market. It's all free test dollars on Stellar testnet.";
const CHAT: [number, string][] = [
  [0, "Saka is scoring this weekend, I'm telling you."],
  [1, "Saka? Chelsea go lock am down."],
  [2, "Una dey argue again. Make BanterAI settle it."],
  [3, "Over 2.5 goals in every big game this week. Mark it."],
];

/** The demo friend's wallet key: derived from the server secret, so the server can bet for them. */
export const friendKey = (seed: string, handle: string) => Keypair.fromRawEd25519Seed(createHash("sha256").update(`${seed}:demo:${handle}`).digest());

let seeding: Promise<string> | undefined;
let toppingUp: Promise<void> | undefined;

const circleReady = (d: DemoDeps) => (seeding ??= ensureDemoCircle(d).finally(() => (seeding = undefined)));

/** Open what's missing. Football data being down never gets in the way of the circle itself. */
const topUp = (d: DemoDeps, circleId: string) =>
  (toppingUp ??= topUpMarkets(d, circleId)
    .catch((e) => (d.log ?? console.error)("demo: couldn't top up the markets", e))
    .finally(() => (toppingUp = undefined)));

/**
 * Make sure the demo circle exists with friends and three live markets. The server calls this at
 * startup and every half hour, so a judge's tap only adds them to a circle that's ready.
 */
export async function prepareDemo(d: DemoDeps): Promise<string> {
  const circleId = await circleReady(d);
  await topUp(d, circleId);
  return circleId;
}

/** Join the demo circle, creating it first if needed; its markets fill up behind. Returns its id. */
export async function joinDemo(d: DemoDeps, user: { id: string }): Promise<{ circleId: string }> {
  const circleId = await circleReady(d);
  void topUp(d, circleId);
  await d.db.insert(circleMembers).values({ circleId, userId: user.id }).onConflictDoNothing();
  return { circleId };
}

async function ensureFriends(d: DemoDeps) {
  const out = [];
  for (const f of DEMO_FRIENDS) {
    let [u] = await d.db.select().from(users).where(eq(users.handle, f.handle));
    if (!u) {
      const kp = friendKey(d.seed, f.handle);
      const publicKey = Buffer.from(kp.rawPublicKey()).toString("hex");
      const accountAddress = await d.accounts.createWallet({ kind: "demo", publicKey });
      await d.accounts.mintTestUsd(accountAddress, FRIEND_FLOAT);
      [u] = await d.db.insert(users).values({ handle: f.handle, displayName: f.handle, accountAddress, signerKind: "demo", isDemo: true, signerPublicKey: publicKey }).returning();
    }
    out.push(u);
  }
  return out;
}

async function ensureDemoCircle(d: DemoDeps): Promise<string> {
  const friends = await ensureFriends(d);
  let [c] = await d.db.select().from(circles).where(and(eq(circles.isDemo, true), eq(circles.name, DEMO_CIRCLE)));
  if (!c) {
    [c] = await d.db.insert(circles).values({ name: DEMO_CIRCLE, inviteCode: `demo${createHash("sha256").update(d.seed).digest("hex").slice(0, 6)}`, ownerId: friends[0].id, isDemo: true }).returning();
    await d.db.insert(circleMembers).values(friends.map((f, i) => ({ circleId: c.id, userId: f.id, role: i === 0 ? ("owner" as const) : ("member" as const) })));
    const t0 = d.now().getTime() - CHAT.length * 90_000;
    for (const [i, [who, body]] of CHAT.entries()) {
      await d.db.insert(messages).values({ circleId: c.id, authorId: friends[who].id, kind: "text", body, createdAt: new Date(t0 + i * 90_000) });
    }
    await postAgentMessage(d.db, d.hub, c.id, WELCOME, d.now());
  }
  // A demo circle seeded before the wording changed says it the new way too.
  await d.db.update(messages).set({ body: WELCOME }).where(and(eq(messages.circleId, c.id), eq(messages.kind, "agent"), like(messages.body, "Tag me with a claim%Bets are in%")));
  return c.id;
}

/** Keep three live markets in the demo circle, on the next real matches. */
async function topUpMarkets(d: DemoDeps, circleId: string) {
  const now = d.now();
  const open = await d.db
    .select()
    .from(markets)
    .where(and(eq(markets.circleId, circleId), eq(markets.status, "open"), gt(markets.closeAt, now)));
  const live = open.filter((m) => !(m.subject as { replay?: boolean }).replay);
  let need = 3 - live.length;
  if (need <= 0) return;
  const taken = new Set(live.map((m) => (m.subject as { fixture?: { key: string } }).fixture?.key));
  const fixtures = (await d.draft.espn.getFixtures(now, new Date(now.getTime() + 7 * 86_400_000)))
    .filter((f) => f.status === "scheduled" && f.kickoffUtc.getTime() > now.getTime() + 30 * 60_000 && !taken.has(f.key))
    .sort((a, b) => a.kickoffUtc.getTime() - b.kickoffUtc.getTime());
  for (const f of fixtures) {
    if (need <= 0) break;
    const claim: ParsedClaim = { kind: "team_win", team: f.home.name, opponent: f.away.name };
    const out = await draftMarket(claim, { userTz: "Africa/Lagos", nowUtc: now, circleId, creatorId: null }, d.draft);
    if (!("draft" in out)) continue;
    const m = await insertDraft(d.db, out.draft);
    try {
      const tx = await d.chain.createMarket({ onchainId: m.onchainId, closeTs: Math.floor(m.closeAt.getTime() / 1000), liquidity: m.liquidity, p0Bps: m.p0Bps, metaHash: m.metaHash });
      await d.db.update(markets).set({ status: "open", createdTx: tx }).where(eq(markets.id, m.id));
      await postAgentMessage(d.db, d.hub, circleId, m.question, d.now(), m.id);
      need--;
    } catch (e) {
      await d.db.delete(markets).where(eq(markets.id, m.id));
      (d.log ?? console.error)(`demo: couldn't open a market for ${f.key}`, e);
    }
  }
}
