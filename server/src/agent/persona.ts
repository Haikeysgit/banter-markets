// Everything BanterAI says, in one place (spec: playful, light Nigerian banter; roasts results,
// never people; never pushes anyone to bet more). A test checks every line against banned phrases.

export const HELP =
  'Tag me with a claim the match can settle, like "@BanterAI Saka scores", "Arsenal win their next match" or "over 2.5 goals in the Liverpool game". I\'ll turn it into a market.';

export const OPINION =
  "That's an opinion, and football data can't settle it. Try something the match can prove, like \"Saka scores\" or \"Arsenal win their next match\".";

export const NO_OPEN_MARKET = "There's no open market in this circle yet. Tag me with a claim and I'll make one.";

/** Tagged, but the football data can't be reached: say so rather than leave them hanging. */
export const DATA_DOWN = "I can't reach the football data right now, so I can't open that market. Try me again in a few minutes.";

/** One person has asked a lot in a few minutes; said once, then it stays quiet for them. */
export const SLOW_DOWN = "That's a lot from you in one go. Give me about ten minutes, then tag me again.";

/** The claim says something won't happen: the market asks if it will, so they'd back NO. */
export const NO_SIDE = "Got you. The market asks if it will happen, so you're on the NO side.";

/** The card below isn't exactly what they said: say what's different before they see it. */
export function closest(missing?: string): string {
  return missing ? `I can't settle that exactly. What I'd be leaving out: ${missing}. This is the closest I can do:` : "I can't settle that exactly. This is the closest I can do:";
}

export function whatDoIWin(question: string, stake: string, yes: string, no: string): string {
  return `On "${question}": ${stake} on YES pays ${yes}. ${stake} on NO pays ${no}. The price moves as people pick sides, and your payout locks the moment you pick yours.`;
}

export function pool(question: string, total: string, yesPct: number): string {
  return `"${question}": ${total} in so far. YES ${yesPct}%, NO ${100 - yesPct}%.`;
}

/** Always the real time left, whenever it goes out. */
export function nudge(question: string, msLeft: number, emptySide?: "YES" | "NO"): string {
  const mins = Math.round(msLeft / 60_000);
  const left = mins < 1 ? "less than a minute" : mins === 1 ? "1 minute" : `${mins} minutes`;
  return `"${question}" closes in ${left}.${emptySide ? ` Nobody on ${emptySide} yet. Anyone see it differently?` : ""}`;
}

export function replayOpen(played: string, secondsLeft: number): string {
  return `This match was already played on ${played}. Pick a side: it closes in ${secondsLeft} seconds, then I check the real result and pay whoever called it. Want to see a win land? Peek at the real score on the card first.`;
}

export const REPLAY_CLOSED = "That market is closed. Checking the real result and settling on Stellar now.";

export function replayResult(score: string, outcome: "yes" | "no", winners: { handle: string; amount: string }[]): string {
  const paid = winners.length ? `Paid out: ${winners.map((w) => `@${w.handle} ${w.amount}`).join(", ")}.` : `Nobody backed ${outcome.toUpperCase()}, so there was no one to pay.`;
  return `It finished ${score}. Settled ${outcome.toUpperCase()}. ${paid}`;
}

export function announce(question: string, outcome: "yes" | "no" | "void", winners: { handle: string; amount: string }[]): string {
  if (outcome === "void") return `"${question}" was voided. Everyone gets their money back.`;
  const called = winners.length ? `Called it: ${winners.map((w) => `@${w.handle} (${w.amount})`).join(", ")}.` : "Nobody called this one. The ball don't lie.";
  return `"${question}" settled ${outcome.toUpperCase()}. ${called}`;
}

/** Shown on the bet sheet before confirming, never posted in the chat. */
export const RISKY_BET = "That's more than half your balance on one market. Happy to go ahead?";

/** Every line BanterAI can say, filled with sample values, for the copy check. */
export function allCopySamples(): string[] {
  const q = "Will Bukayo Saka score against Everton?";
  return [
    HELP,
    OPINION,
    NO_OPEN_MARKET,
    DATA_DOWN,
    SLOW_DOWN,
    NO_SIDE,
    closest(),
    closest("whether the goal is a header"),
    RISKY_BET,
    whatDoIWin(q, "$10.00", "$19.90", "$20.40"),
    pool(q, "$340.00", 62),
    nudge(q, 600_000),
    nudge(q, 60_000, "NO"),
    nudge(q, 20_000, "YES"),
    replayOpen("Sat 5 Dec 2026", 45),
    REPLAY_CLOSED,
    replayResult("Chelsea 2-0 Liverpool", "yes", [{ handle: "ada_demo", amount: "$310.00" }]),
    replayResult("Chelsea 2-0 Liverpool", "no", []),
    announce(q, "yes", [{ handle: "ada", amount: "$19.90" }]),
    announce(q, "no", []),
    announce(q, "void", []),
  ];
}
