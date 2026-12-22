// Pictures for market cards: a player's photo when the market is about a player, otherwise the
// club badges. They load from the football sources' own image servers; the app shows the club's
// letters when a picture is missing. Club marks and photos belong to their owners (design/ASSETS.md).
import type { MarketSubject, PlayerRef } from "../resolver/rules.js";
import { matchPlayer, teamName } from "./names.js";
import teamIds from "./teamIds.json" with { type: "json" };

export type Badge = { name: string; url?: string };
export type Art = { face?: { name: string; url: string }; badges: Badge[] };

const badge = (key: string): Badge => {
  const id = (teamIds as Record<string, string>)[key];
  return { name: teamName(key), ...(id ? { url: `https://a.espncdn.com/combiner/i?img=/i/teamlogos/soccer/500/${id}.png&h=96&w=96` } : {}) };
};

type Photo = { name: string; shortName?: string; teamKey: string; photo?: string };
let photos = new Map<string, Photo[]>();

/** Premier League players and their photo ids, from the squad list (FPL). */
export function rememberPhotos(squads: Photo[]) {
  const next = new Map<string, Photo[]>();
  for (const p of squads) if (p.photo) next.set(p.teamKey, [...(next.get(p.teamKey) ?? []), p]);
  if (next.size) photos = next;
}

function faceOf(p: PlayerRef): Art["face"] {
  const squad = photos.get(p.teamKey) ?? [];
  const i = matchPlayer(squad, p);
  return i === undefined ? undefined : { name: p.name, url: `https://resources.premierleague.com/premierleague25/photos/players/110x140/${squad[i].photo}.png` };
}

export function artFor(subject: MarketSubject | undefined): Art {
  const spec = subject?.spec;
  if (!spec) return { badges: [] };
  if (spec.kind === "season") return { badges: [spec.teamKey, ...(spec.otherKey ? [spec.otherKey] : [])].map(badge) };
  if ("player" in spec) return { face: faceOf(spec.player), badges: [badge(spec.player.teamKey)] };
  const key = "fixture" in subject ? subject.fixture?.key : undefined;
  return { badges: key ? key.split("|").slice(0, 2).map(badge) : [] };
}
