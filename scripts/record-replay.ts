// Records real finished matches from ESPN and Fantasy Premier League into fixtures/replay/, keyed by
// request URL, so tests and the judges' "historical replay" mode run on real data with no network.
// Responses are trimmed to the fields the app reads. Re-run to refresh.
import { mkdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";

const OUT = "fixtures/replay";
const ESPN = "https://site.api.espn.com/apis/site/v2/sports/soccer";
const FPL = "https://fantasy.premierleague.com/api";
const GAMEWEEKS = [14, 15];
const LALIGA_DATES = ["20261213"];
const index: Record<string, string> = {};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function get(url: string) {
  await sleep(400); // gentle on unofficial APIs
  const res = await fetch(url, { headers: { "user-agent": "Mozilla/5.0" } });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.json();
}

function save(url: string, data: unknown) {
  const name = createHash("sha1").update(url).digest("hex").slice(0, 16) + ".json";
  writeFileSync(`${OUT}/${name}`, JSON.stringify(data));
  index[url] = name;
}

const pick = (o: any, keys: string[]) => Object.fromEntries(keys.filter((k) => k in o).map((k) => [k, o[k]]));

function trimSummary(s: any) {
  return {
    header: { competitions: s.header.competitions.map((c: any) => ({ id: c.id, date: c.date, status: c.status, competitors: c.competitors.map((t: any) => ({ homeAway: t.homeAway, score: t.score, team: pick(t.team, ["id", "displayName", "abbreviation", "shortDisplayName"]) })) })) },
    boxscore: { teams: (s.boxscore?.teams ?? []).map((t: any) => ({ team: pick(t.team, ["id", "displayName", "abbreviation"]), statistics: t.statistics.map((x: any) => pick(x, ["name", "displayValue"])) })) },
    rosters: (s.rosters ?? []).map((r: any) => ({
      homeAway: r.homeAway,
      team: pick(r.team, ["id", "displayName", "abbreviation"]),
      roster: (r.roster ?? []).map((p: any) => ({ starter: p.starter, subbedIn: p.subbedIn, subbedOut: p.subbedOut, athlete: pick(p.athlete, ["id", "displayName", "fullName", "lastName"]), stats: (p.stats ?? []).map((x: any) => pick(x, ["name", "value"])) })),
    })),
    // Same nesting as the live API, so the provider reads recordings and live data the same way.
    keyEvents: (s.keyEvents ?? []).map((k: any) => ({ type: { text: k.type?.text }, clock: { displayValue: k.clock?.displayValue }, period: { number: k.period?.number }, team: k.team ? pick(k.team, ["id", "displayName"]) : undefined, participants: (k.participants ?? []).map((p: any) => ({ athlete: pick(p.athlete ?? {}, ["id", "displayName"]) })), scoringPlay: k.scoringPlay })),
    // The price from before kickoff, so a replay opens where the real match did. Numbers only.
    pickcenter: (s.pickcenter ?? []).map((p: any) => ({
      provider: pick(p.provider ?? {}, ["priority"]),
      ...pick(p, ["overUnder", "overOdds", "underOdds"]),
      homeTeamOdds: pick(p.homeTeamOdds ?? {}, ["moneyLine"]),
      drawOdds: pick(p.drawOdds ?? {}, ["moneyLine"]),
      awayTeamOdds: pick(p.awayTeamOdds ?? {}, ["moneyLine"]),
    })),
  };
}

mkdirSync(OUT, { recursive: true });

// Fantasy Premier League: players and teams, then fixtures and per-match minutes for each gameweek.
const boot = await get(`${FPL}/bootstrap-static/`);
save(`${FPL}/bootstrap-static/`, {
  teams: boot.teams.map((t: any) => pick(t, ["id", "name", "short_name"])),
  elements: boot.elements.map((e: any) => pick(e, ["id", "first_name", "second_name", "web_name", "team", "element_type"])),
  events: boot.events.map((e: any) => pick(e, ["id", "deadline_time", "finished"])),
});
const dates = new Set<string>();
for (const gw of GAMEWEEKS) {
  const fx = await get(`${FPL}/fixtures/?event=${gw}`);
  save(`${FPL}/fixtures/?event=${gw}`, fx);
  for (const f of fx) dates.add(f.kickoff_time.slice(0, 10).replaceAll("-", ""));
  const live = await get(`${FPL}/event/${gw}/live/`);
  save(`${FPL}/event/${gw}/live/`, {
    elements: live.elements.map((e: any) => ({ id: e.id, starts: e.stats.starts, minutes: e.stats.minutes, explain: e.explain.map((x: any) => ({ fixture: x.fixture, stats: x.stats.filter((s: any) => ["minutes"].includes(s.identifier)).map((s: any) => pick(s, ["identifier", "value"])) })) })),
  });
}

// ESPN: scoreboards for those dates, then a trimmed summary per finished match.
async function espnDay(league: string, date: string) {
  const url = `${ESPN}/${league}/scoreboard?dates=${date}`;
  const sb = await get(url);
  save(url, sb);
  for (const ev of sb.events ?? []) {
    if (ev.competitions[0].status.type.name !== "STATUS_FULL_TIME") continue;
    const surl = `${ESPN}/${league}/summary?event=${ev.id}`;
    save(surl, trimSummary(await get(surl)));
  }
  return (sb.events ?? []).length;
}
let n = 0;
for (const d of dates) n += await espnDay("eng.1", d);
for (const d of LALIGA_DATES) await espnDay("esp.1", d);
writeFileSync(`${OUT}/index.json`, JSON.stringify(index, null, 1));
console.log(`recorded ${Object.keys(index).length} responses; ${n} EPL matches over ${dates.size} days`);
