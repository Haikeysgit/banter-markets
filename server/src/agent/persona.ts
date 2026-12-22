// Everything BanterAI says, in one place (spec: playful, light Nigerian banter; roasts results,
// never people; never pushes anyone to bet more). A test checks every line against banned phrases.

export const HELP =
  'Tag me with a claim the match can settle, like "@BanterAI Saka scores", "Arsenal beat Chelsea" or "over 2.5 goals in Liverpool v Leeds". I\'ll turn it into a market.';

export const OPINION =
  "That's an opinion, and football data can't settle it. Try something the match can prove, like \"Saka scores\" or \"Arsenal beat Chelsea\".";

export const NO_OPEN_MARKET = "There's no open market in this circle yet. Tag me with a claim and I'll make one.";

/** Tagged, but the football data can't be reached: say so rather than leave them hanging. */
export const DATA_DOWN = "I can't reach the football data right now, so I can't open that market. Try me again in a few minutes.";

export function whatDoIWin(question: string, stake: string, yes: string, no: string): string {
  return `On "${question}": ${stake} on YES pays ${yes}. ${stake} on NO pays ${no}. Odds move as people bet, and your payout locks when you bet.`;
}

export function pool(question: string, total: string, yesPct: number): string {
  return `"${question}": ${total} bet so far. YES ${yesPct}%, NO ${100 - yesPct}%.`;
}

export function nudge(question: string, emptySide?: "YES" | "NO"): string {
  return emptySide
    ? `10 minutes to kickoff on "${question}". Nobody on ${emptySide} yet. Anyone see it differently?`
    : `10 minutes to kickoff on "${question}". Betting closes at kickoff.`;
}

export function announce(question: string, outcome: "yes" | "no" | "void", winners: { handle: string; amount: string }[]): string {
  if (outcome === "void") return `"${question}" was voided. Everyone who bet gets their money back.`;
  const called = winners.length ? `Called it: ${winners.map((w) => `@${w.handle} (${w.amount})`).join(", ")}.` : "Nobody called this one. The ball don't lie.";
  return `Full time. "${question}" settled ${outcome.toUpperCase()}. ${called}`;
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
    RISKY_BET,
    whatDoIWin(q, "$10.00", "$19.90", "$20.40"),
    pool(q, "$340.00", 62),
    nudge(q),
    nudge(q, "NO"),
    nudge(q, "YES"),
    announce(q, "yes", [{ handle: "ada", amount: "$19.90" }]),
    announce(q, "no", []),
    announce(q, "void", []),
  ];
}
