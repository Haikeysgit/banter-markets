// Name normalisation and the canonical team table. Providers spell teams differently (ESPN
// "Manchester City"/"MNC", FPL "Man City"/"MCI"); every spelling and common nickname maps to one key.

const SPECIAL: Record<string, string> = { ø: "o", æ: "ae", œ: "oe", ß: "ss", ł: "l", đ: "d", ð: "d", þ: "th", ı: "i" };

/** Lowercase, accents stripped, punctuation to spaces: "Martin Ødegaard" -> "martin odegaard". */
export function normalize(s: string): string {
  return s
    .toLowerCase()
    .replace(/[øæœßłđðþı]/g, (c) => SPECIAL[c])
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export const slug = (s: string) => normalize(s).replace(/ /g, "-");

type TeamRow = { key: string; name: string; aliases: string[] };

const TEAMS: TeamRow[] = [
  { key: "arsenal", name: "Arsenal", aliases: ["ars", "gunners", "the arsenal"] },
  { key: "aston-villa", name: "Aston Villa", aliases: ["avl", "villa"] },
  { key: "bournemouth", name: "AFC Bournemouth", aliases: ["bou", "afc bournemouth", "cherries"] },
  { key: "brentford", name: "Brentford", aliases: ["bre", "bees"] },
  { key: "brighton", name: "Brighton & Hove Albion", aliases: ["bha", "brighton and hove albion", "seagulls"] },
  { key: "chelsea", name: "Chelsea", aliases: ["che", "blues"] },
  { key: "coventry-city", name: "Coventry City", aliases: ["cov", "coventry", "sky blues"] },
  { key: "crystal-palace", name: "Crystal Palace", aliases: ["cry", "palace", "eagles"] },
  { key: "everton", name: "Everton", aliases: ["eve", "toffees"] },
  { key: "fulham", name: "Fulham", aliases: ["ful", "cottagers"] },
  { key: "hull-city", name: "Hull City", aliases: ["hul", "hull", "tigers"] },
  { key: "ipswich-town", name: "Ipswich Town", aliases: ["ips", "ipswich", "tractor boys"] },
  { key: "leeds-united", name: "Leeds United", aliases: ["lee", "leeds"] },
  { key: "liverpool", name: "Liverpool", aliases: ["liv", "reds", "pool"] },
  { key: "manchester-city", name: "Manchester City", aliases: ["mci", "mnc", "man city", "city", "citizens"] },
  { key: "manchester-united", name: "Manchester United", aliases: ["mun", "man", "man utd", "man united", "man u", "united", "red devils"] },
  { key: "newcastle-united", name: "Newcastle United", aliases: ["new", "newcastle", "magpies", "toon"] },
  { key: "nottingham-forest", name: "Nottingham Forest", aliases: ["nfo", "forest", "nott m forest", "nottm forest"] },
  { key: "sunderland", name: "Sunderland", aliases: ["sun", "black cats"] },
  { key: "tottenham-hotspur", name: "Tottenham Hotspur", aliases: ["tot", "spurs", "tottenham"] },
  { key: "west-ham-united", name: "West Ham United", aliases: ["whu", "west ham", "hammers"] },
  { key: "wolverhampton-wanderers", name: "Wolverhampton Wanderers", aliases: ["wol", "wolves"] },
  { key: "leicester-city", name: "Leicester City", aliases: ["lei", "leicester", "foxes"] },
  { key: "southampton", name: "Southampton", aliases: ["sou", "saints"] },
  { key: "burnley", name: "Burnley", aliases: ["bur", "clarets"] },
  { key: "barcelona", name: "Barcelona", aliases: ["barca", "fc barcelona", "bar", "blaugrana"] },
  { key: "real-madrid", name: "Real Madrid", aliases: ["madrid", "rma", "los blancos"] },
  { key: "atletico-madrid", name: "Atlético Madrid", aliases: ["atletico", "atleti", "atm"] },
  { key: "paris-saint-germain", name: "Paris Saint-Germain", aliases: ["psg", "paris sg", "paris"] },
  { key: "bayern-munich", name: "Bayern Munich", aliases: ["bayern", "fc bayern", "bayern munchen"] },
  { key: "borussia-dortmund", name: "Borussia Dortmund", aliases: ["dortmund", "bvb"] },
  { key: "internazionale", name: "Inter Milan", aliases: ["inter", "inter milan", "int"] },
  { key: "ac-milan", name: "AC Milan", aliases: ["milan", "mil"] },
  { key: "juventus", name: "Juventus", aliases: ["juve", "juv"] },
  { key: "napoli", name: "Napoli", aliases: ["nap"] },
];

const ALIAS = new Map<string, TeamRow>();
for (const t of TEAMS) for (const a of [t.key.replace(/-/g, " "), t.name, ...t.aliases]) ALIAS.set(normalize(a), t);

/** Canonical key for a provider's team name or abbreviation; unknown teams get a stable slug. */
export function teamKey(nameOrAbbr: string): string {
  return ALIAS.get(normalize(nameOrAbbr))?.key ?? slug(nameOrAbbr);
}

export type TeamCandidate = { key: string; name: string; score: number };

export function findTeams(query: string, extra: { key: string; name: string }[] = []): TeamCandidate[] {
  const q = normalize(query);
  if (!q) return [];
  const exact = ALIAS.get(q);
  if (exact) return [{ key: exact.key, name: exact.name, score: 1 }];
  const out = new Map<string, TeamCandidate>();
  const consider = (key: string, name: string, names: string[]) => {
    for (const n of names.map(normalize)) {
      if (q.length >= 3 && (n.startsWith(q) || n.split(" ").includes(q))) out.set(key, { key, name, score: 0.7 });
    }
  };
  for (const t of TEAMS) consider(t.key, t.name, [t.name, ...t.aliases]);
  for (const t of extra) if (!out.has(t.key)) consider(t.key, t.name, [t.name]);
  return [...out.values()];
}
