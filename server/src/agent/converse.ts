// BanterAI's conversation in one circle: read a message, keep the claim it is working on, ask one
// question when something is unclear, and edit the open draft on follow-ups ("make it 2+",
// "Palmer, not Saka") instead of starting over. State is per circle and server-side, so it works
// for every member and survives reloads.
import { eq } from "drizzle-orm";

import type { Db } from "../db/client.js";
import { agentState, markets } from "../db/schema.js";
import { normalize, teamName } from "../football/names.js";
import type { MarketSubject } from "../resolver/rules.js";
import { insertDraft, replaceDraft } from "../markets/service.js";
import type { ParsedClaim } from "./claim.js";
import { draftMarket, type ChoiceOption, type DraftDeps, type PendingChoice } from "./draft.js";
import type { LlmChain } from "./llm.js";
import { NO_SIDE, closest } from "./persona.js";
import { parseClaim } from "./parse.js";

export const IDLE_MS = 30 * 60_000;

export type AgentDeps = { db: Db; draft: DraftDeps; llm?: LlmChain; now: () => Date };
export type Speaker = { circleId: string; userId: string; userTz: string; matchday?: boolean };

export type AgentReply =
  | { type: "draft"; marketId: string; question: string; ruleText: string; p0Bps: number; closeAt: string; note?: string }
  | { type: "clarify"; text: string }
  | { type: "refuse"; text: string };

type State = { claim: ParsedClaim; pending: PendingChoice | null; marketId: string | null };

/** The circle's open conversation, or null when there is none or it has ended. */
async function load(db: Db, circleId: string, now: Date): Promise<State | null> {
  const [row] = await db.select().from(agentState).where(eq(agentState.circleId, circleId));
  if (!row) return null;
  let ended = now.getTime() - row.updatedAt.getTime() >= IDLE_MS;
  if (!ended && row.marketId) {
    const [m] = await db.select({ status: markets.status }).from(markets).where(eq(markets.id, row.marketId));
    ended = !m || m.status !== "draft"; // created (or gone): nothing left to edit
  }
  if (ended) {
    await endConversation(db, circleId);
    return null;
  }
  return { claim: row.claim as ParsedClaim, pending: (row.pending as PendingChoice | null) ?? null, marketId: row.marketId };
}

async function save(db: Db, circleId: string, s: State, now: Date) {
  const values = { circleId, claim: s.claim, pending: s.pending, marketId: s.marketId, updatedAt: now };
  await db.insert(agentState).values(values).onConflictDoUpdate({ target: agentState.circleId, set: values });
}

/** "Not now", or the market was created: forget the conversation. */
export async function endConversation(db: Db, circleId: string) {
  await db.delete(agentState).where(eq(agentState.circleId, circleId));
}

const ORDINALS: Record<string, number> = { "1": 0, first: 0, one: 0, "2": 1, second: 1, two: 1, "3": 2, third: 2, three: 2, "4": 3, fourth: 3, four: 3 };
const FILLER = new Set(["the", "one", "i", "mean", "na", "abeg", "pls", "please", "it", "is", "guy", "option"]);

/** Which offered option a reply picks: "Martinelli", "the first one", "2". Undefined if unclear. */
function pick(options: ChoiceOption[], text: string): ChoiceOption | undefined {
  const ws = normalize(text).split(" ").filter((w) => w && !FILLER.has(w));
  if (!ws.length) return undefined;
  if (ws.length === 1 && ws[0] in ORDINALS) return options[ORDINALS[ws[0]]];
  const hits = options.filter((o) => ws.every((w) => normalize(o.label).split(" ").includes(w)));
  return hits.length === 1 ? hits[0] : undefined;
}

function applyChoice(claim: ParsedClaim, p: PendingChoice, o: ChoiceOption): ParsedClaim {
  if (p.field === "player") return { ...claim, player: o.name, team: teamName(o.teamKey) };
  return { ...claim, [p.field]: o.name };
}

const WHEN_WORDS = /^(today|tonight|tomorrow|(?:mon|tues|wednes|thurs|fri|satur|sun)day)$/i;

/** Rule-based follow-up edits for when no LLM is available. Undefined: not an edit. */
export function followUp(text: string, c: ParsedClaim): ParsedClaim | undefined {
  const t = text.trim().replace(/[!.]+$/, "");
  // "make it 2+", "2+ then", "change to 3"
  let m: RegExpMatchArray | null = t.match(/^(?:no,?\s*)?(?:make it|change(?: it)? to|let it be)?\s*(\d{1,2})\s*(\+|or more|plus)?(?:\s+then)?$/i);
  if (m && c.n !== undefined) return { ...c, n: Number(m[1]), ...(m[2] ? { op: "gte" as const } : {}) };
  // "Palmer, not Saka" / "not Saka, Palmer"
  const rev = t.match(/^not\s+(.+?),\s*(.+)$/i);
  const fwd = t.match(/^(.+?),?\s+not\s+(.+)$/i);
  const swap = rev ? { to: rev[2], from: rev[1] } : fwd ? { to: fwd[1], from: fwd[2] } : undefined;
  if (swap) {
    const from = normalize(swap.from).split(" ");
    for (const field of ["player", "team", "opponent"] as const) {
      const cur = c[field];
      if (cur && normalize(cur).split(" ").some((w) => from.includes(w))) {
        // A different player may play for another team: drop the old team hint.
        return { ...c, [field]: swap.to.trim(), ...(field === "player" ? { team: undefined } : {}) };
      }
    }
    return undefined;
  }
  // "Palmer instead"
  m = t.match(/^(.+?)\s+instead$/i);
  if (m) return c.player ? { ...c, player: m[1], team: undefined } : { ...c, team: m[1] };
  // "tomorrow"
  if (WHEN_WORDS.test(t)) return { ...c, when: t.toLowerCase() === "tonight" ? "today" : t.toLowerCase() };
  return undefined;
}

/**
 * How to treat a message. Tagged messages use the defaults. For untagged chat, behaviors.ts sets
 * `quiet` (speak only with a draft), `allowNew` (a fresh claim may become an offer) and `useLlm`
 * (spend free quota only on messages that look like claims or edits).
 */
export type ConverseOpts = { allowNew?: boolean; quiet?: boolean; useLlm?: boolean };

/** Whether this circle has a conversation BanterAI is still in (an open draft or question). */
export async function hasOpenConversation(db: Db, circleId: string, now: Date): Promise<boolean> {
  return (await load(db, circleId, now)) !== null;
}

export async function converse(d: AgentDeps, who: Speaker, text: string, opts: ConverseOpts = {}): Promise<AgentReply | null> {
  const { allowNew = true, quiet = false, useLlm = true } = opts;
  const now = d.now();
  const state = await load(d.db, who.circleId, now);

  // An answer to the question BanterAI asked.
  if (state?.pending) {
    const o = pick(state.pending.options, text);
    if (o) return redraft(d, who, applyChoice(state.claim, state.pending, o), state.marketId);
  }

  const parsed = await parseClaim(text, { userTz: who.userTz, nowUtc: now }, useLlm ? d.llm : undefined, state?.claim);
  if (parsed && "claim" in parsed) {
    if (parsed.edit && state) {
      const [open] = state.marketId ? await d.db.select({ question: markets.question }).from(markets).where(eq(markets.id, state.marketId)) : [];
      return redraft(d, who, parsed.claim, state.marketId, false, { said: text, lost: parsed.lost, judge: useLlm, earlier: open?.question });
    }
    if (allowNew) return redraft(d, who, parsed.claim, null, quiet, { said: text, lost: parsed.lost, judge: useLlm });
    return null;
  }
  if (!quiet && parsed && "refuse" in parsed) return { type: "refuse", text: parsed.refuse };
  if (!quiet && parsed && "clarify" in parsed) return { type: "clarify", text: parsed.clarify };

  // Not a new claim: maybe a follow-up to the open one.
  if (state) {
    const edited = followUp(text, state.claim);
    if (edited) return redraft(d, who, edited, state.marketId);
  }
  return null;
}

/** What our data already settled, so a checker with an old memory (a player's last club) can't doubt it. */
function lookedUp(subject: MarketSubject): string[] {
  const { spec } = subject;
  if (!("player" in spec) || !("fixture" in subject)) return [];
  const club = teamName(spec.player.teamKey);
  return [`${spec.player.name} plays for ${club} now and is the player the friend means`, `the match in the rule is ${club}'s, and is the one the friend means`];
}

/**
 * The question as the checker should read it. When the friend didn't name the opponent ("his next
 * game"), ours still does, and a checker can take that for a change: say "in that match" instead.
 */
function asTheyMeantIt(said: string, question: string): string {
  const m = /^(.+) against (.+)\?$/.exec(question);
  if (!m) return question;
  const words = normalize(said).split(" ");
  const named = normalize(m[2]).split(" ").some((w) => w.length > 2 && words.includes(w));
  return named ? question : `${m[1]} in that match?`;
}

/** The only "difference" is the opponent the question names. The match was looked up, so that's no change. */
function onlyNamesTheMatch(missing: string | undefined, question: string): boolean {
  const opponent = normalize(/ against (.+)\?$/.exec(question)?.[1] ?? "");
  if (!missing || !opponent) return false;
  const rest = ` ${normalize(missing)} `.replace(` ${opponent} `, " ").trim().split(" ").filter(Boolean);
  return rest.every((w) => /^(?:that|it|is|its|s|the|being|and|specific|specifically|only|opponent|opponents|match|game|against|versus|v|vs)$/.test(w));
}

async function redraft(d: AgentDeps, who: Speaker, claim: ParsedClaim, marketId: string | null, quiet = false, check?: { said: string; lost?: string; judge: boolean; earlier?: string }): Promise<AgentReply | null> {
  const now = d.now();
  const out = await draftMarket(claim, { userTz: who.userTz, nowUtc: now, circleId: who.circleId, creatorId: who.userId, matchday: who.matchday }, d.draft);
  // An unprompted offer that can't become a clean draft says nothing at all.
  if (quiet && !("draft" in out)) return null;
  if ("refuse" in out) return { type: "refuse", text: out.refuse };
  if ("clarify" in out) {
    await save(d.db, who.circleId, { claim, pending: out.pending, marketId }, now);
    return { type: "clarify", text: out.clarify };
  }
  // Nobody sees a question that quietly changed what was said. An edit ("make it 2+") is compared
  // together with the question it changes.
  let note: string | undefined;
  if (check) {
    const j = check.judge ? await d.llm?.judge(check.said, asTheyMeantIt(check.said, out.draft.question), out.draft.ruleText, check.earlier, lookedUp(out.draft.subject as MarketSubject)) : undefined;
    const found = j?.meaning ?? (check.lost ? "different" : "same");
    const meaning = found === "different" && onlyNamesTheMatch(j?.missing ?? check.lost, out.draft.question) ? "same" : found;
    if (meaning === "different") {
      if (quiet) return null; // unprompted, only an exact match is worth interrupting for
      note = closest((j?.missing ?? check.lost)?.trim().replace(/[.!?]+$/, ""));
    } else if (meaning === "opposite") note = NO_SIDE;
  }
  const m = (marketId && (await replaceDraft(d.db, marketId, out.draft))) || (await insertDraft(d.db, out.draft));
  await save(d.db, who.circleId, { claim, pending: null, marketId: m.id }, now);
  return { type: "draft", marketId: m.id, question: m.question, ruleText: m.ruleText, p0Bps: m.p0Bps, closeAt: m.closeAt.toISOString(), ...(note ? { note } : {}) };
}
