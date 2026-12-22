// Rule-based parser for when no LLM is available (spec, "Fallback with no LLM key"). It handles
// the six spec patterns, light Pidgin ("Saka go score") included, and refuses opinion claims.
import type { ParsedClaim, ParseResult } from "./claim.js";
import { OPINION as OPINION_REPLY } from "./persona.js";

const NAME = "([A-Za-zÀ-ÿ'.\\- ]{2,40}?)";
const WILL = "(?:will |to |go |gon |gonna |shall )?";
const WHEN = "(?:\\s+(today|tonight|tomorrow|this weekend|on (?:mon|tues|wednes|thurs|fri|satur|sun)day|(?:mon|tues|wednes|thurs|fri|satur|sun)day))?";
const COMPETITION = "premier league|epl|prem|la liga|laliga|serie a|bundesliga|ligue 1|ligue un|champions league|ucl|league|title";
const THIS_SEASON = "(?:\\s+this\\s+(?:season|year))?";
const NEXT = "(?:\\s+(?:in\\s+)?(?:his|their|the)?\\s*next\\s+(?:game|match))?";
const VS = "\\s+(?:vs\\.?|v\\.?|versus|against)\\s+";

const OPINION = /\b(best|better than|worse than|worst|overrated|underrated|goat|greatest|the truth|deserves?|world class|finished|washed)\b/i;

function when(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const w = raw.toLowerCase().replace(/^on /, "");
  if (w === "tonight") return "today";
  if (w === "this weekend") return "weekend";
  return w;
}

const tidy = (s: string) => s.trim().replace(/\s+/g, " ");
const withWhen = (c: ParsedClaim, w: string | undefined): ParsedClaim => (w ? { ...c, when: w } : c);

/** Over 2.5 means 3+; under 2.5 means 2 or fewer; over 3 means 4+; under 3 means 2 or fewer. */
function line(side: string, goals: string): { op: "gte" | "lte"; n: number } {
  const n = Number(goals);
  return side.toLowerCase() === "over" ? { op: "gte", n: Math.floor(n) + 1 } : { op: "lte", n: Math.ceil(n) - 1 };
}

const COUNT_WORDS: Record<string, number> = { brace: 2, "hat-trick": 3, "hat trick": 3, hattrick: 3, "two": 2, "three": 3, "four": 4 };

type Rule = { re: RegExp; build: (m: RegExpMatchArray) => ParsedClaim };

/** Words that point at a match without naming it: "in this game", "in their next match". */
const POINTS_AT = /\b(?:the|this|that|his|her|their|our|your|my|next|any|every|each|all|both|first|last|same|one|a|an)\b/i;
const IN_FIXTURE = new RegExp(`\\b(?:in|for)\\s+(?:the\\s+)?${NAME}${VS}${NAME}(?:\\s+(?:game|match))?${WHEN}$`, "i");
const IN_TEAMS_GAME = new RegExp(`\\b(?:in|for)\\s+(?:the\\s+)?${NAME}(?:['’]s)?\\s+(?:next\\s+)?(?:game|match)\\b`, "i");

/** The match a message names only to say which one: "over 2.5 goals in the Arsenal game". */
export function matchNamedIn(text: string): { team: string; opponent?: string } | undefined {
  const t = tidy(text.replace(/[!?.]+$/g, ""));
  const two = t.match(IN_FIXTURE);
  const names = two ? [two[1], two[2]] : [t.match(IN_TEAMS_GAME)?.[1]];
  if (names.some((n) => !n || POINTS_AT.test(n))) return undefined;
  const [team, opponent] = names.map((n) => tidy(n!));
  return { team, ...(opponent ? { opponent } : {}) };
}

const RULES: Rule[] = [
  // over/under <n> goals in <team>'s game / in <team> vs <team>
  {
    re: /^(over|under)\s+(\d+(?:\.5)?)\s+goals?\s+((?:in|for)\s+.+)$/i,
    build: (m) => ({ kind: "total_goals", ...matchNamedIn(m[3]), ...line(m[1], m[2]) }),
  },
  // <team> vs <team> over/under <n> goals
  {
    re: new RegExp(`^${NAME}${VS}${NAME}\\s+(over|under)\\s+(\\d+(?:\\.5)?)\\s+goals?${WHEN}$`, "i"),
    build: (m) => withWhen({ kind: "total_goals", team: tidy(m[1]), opponent: tidy(m[2]), ...line(m[3], m[4]) }, when(m[5])),
  },
  // <player> gets booked / carded
  {
    re: new RegExp(`^${NAME}\\s+(?:gets?|${WILL}get|${WILL}collect|collects?)\\s+(?:booked|carded|a card|a yellow(?: card)?|yellow(?: card)?)${WHEN}$`, "i"),
    build: (m) => withWhen({ kind: "player_stat", player: tidy(m[1]), stat: "booked", op: "gte", n: 1 }, when(m[2])),
  },
  // <player> plays / features / comes on
  {
    re: new RegExp(`^${NAME}\\s+(?:plays|features|${WILL}(?:play|feature|come on))${NEXT}${WHEN}$`, "i"),
    build: (m) => withWhen({ kind: "player_plays", player: tidy(m[1]) }, when(m[2])),
  },
  // <player> is benched: a claim about starting
  {
    re: new RegExp(`^${NAME}\\s+${WILL}(?:be\\s+|get\\s+)?(?:benched|dropped)${NEXT}${WHEN}$`, "i"),
    build: (m) => withWhen({ kind: "player_starts", player: tidy(m[1]) }, when(m[2])),
  },
  // <player> starts
  {
    re: new RegExp(`^${NAME}\\s+(?:starts|${WILL}start)${NEXT}${WHEN}$`, "i"),
    build: (m) => withWhen({ kind: "player_starts", player: tidy(m[1]) }, when(m[2])),
  },
  // <player> scores <n>+ / <n> or more / a brace / a hat-trick
  {
    re: new RegExp(`^${NAME}\\s+(?:scores|${WILL}score)\\s+(?:(\\d+)\\s*(?:\\+|or more|goals? or more|plus)|(?:an? )?(brace|hat-trick|hat trick|hattrick)|(two|three|four)(?: goals)?)${WHEN}$`, "i"),
    build: (m) => {
      const n = m[2] ? Number(m[2]) : COUNT_WORDS[(m[3] ?? m[4]).toLowerCase()];
      return withWhen({ kind: "player_stat", player: tidy(m[1]), stat: "goals", op: "gte", n }, when(m[5]));
    },
  },
  // <player> will score
  {
    re: new RegExp(`^${NAME}\\s+(?:scores|${WILL}score)${WHEN}$`, "i"),
    build: (m) => withWhen({ kind: "player_stat", player: tidy(m[1]), stat: "goals", op: "gte", n: 1 }, when(m[2])),
  },
  // Season-long: <team> wins <competition> / finishes top four / goes down / finishes above <team>.
  {
    re: new RegExp(`^${NAME}\\s+${WILL}(?:win|lift|take)\\s+(?:the\\s+)?(${COMPETITION})(?:\\s+title)?${THIS_SEASON}$`, "i"),
    build: (m) => ({ kind: "season", team: tidy(m[1]), outcome: "champion", competition: tidy(m[2]) }),
  },
  {
    re: new RegExp(`^${NAME}\\s+${WILL}(?:finish|make|get|be)\\s+(?:in\\s+)?(?:the\\s+)?top\\s+(?:4|four)${THIS_SEASON}$`, "i"),
    build: (m) => ({ kind: "season", team: tidy(m[1]), outcome: "top4" }),
  },
  {
    re: new RegExp(`^${NAME}\\s+${WILL}(?:get\\s+|be\\s+)?(?:relegated|go\\s+down)${THIS_SEASON}$`, "i"),
    build: (m) => ({ kind: "season", team: tidy(m[1]), outcome: "relegated" }),
  },
  {
    re: new RegExp(`^${NAME}\\s+${WILL}finish\\s+(?:above|ahead of|over)\\s+${NAME}${THIS_SEASON}$`, "i"),
    build: (m) => ({ kind: "season", team: tidy(m[1]), outcome: "above", opponent: tidy(m[2]) }),
  },
  // <team> won't lose ("won't" has become "will" by now)
  {
    re: new RegExp(`^${NAME}\\s+(?:will lose|(?:is |are )?unbeaten|avoid defeat)${NEXT}${WHEN}$`, "i"),
    build: (m) => withWhen({ kind: "unbeaten", team: tidy(m[1]) }, when(m[2])),
  },
  // <team> (will) beat / win against <team>
  {
    re: new RegExp(`^${NAME}\\s+${WILL}(?:beat|defeat|win against|win vs\\.?|win over|win)\\s+${NAME}${WHEN}$`, "i"),
    build: (m) => withWhen({ kind: "team_win", team: tidy(m[1]), opponent: tidy(m[2]) }, when(m[3])),
  },
];

export function fallbackParse(text: string): ParseResult {
  // "Won't score" is the NO side of "will score": the market is the same.
  const t = tidy(
    text
      .replace(/@banterai\b/gi, "")
      .replace(/[!?.]+$/g, "")
      .replace(/\b(?:will not|won['’]?t|no go|(?:is|are) not going to|(?:is|are)n['’]?t going to)\b/gi, "will"),
  );
  if (!t) return null;
  if (OPINION.test(t) && /\b(is|are|was|be|dey)\b/i.test(t)) {
    return { refuse: OPINION_REPLY };
  }
  for (const r of RULES) {
    const m = t.match(r.re);
    if (m) return { claim: r.build(m) };
  }
  return null;
}
