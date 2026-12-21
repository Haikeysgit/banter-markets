import { describe, expect, it } from "vitest";

import { EntityIndex, buildPlayerDirectory } from "../src/football/entityIndex.js";
import { EspnProvider } from "../src/football/espn.js";
import { FplProvider } from "../src/football/fpl.js";
import { RateLimiter } from "../src/football/http.js";
import { matchPlayer } from "../src/football/names.js";
import { replayFetch } from "../src/football/replayProvider.js";
import type { FetchJson } from "../src/football/types.js";

// Real recorded matches (scripts/record-replay.ts): Premier League gameweeks 14-15, 2026-27.
const fetchJson = replayFetch("../fixtures/replay");
const espn = new EspnProvider(fetchJson, ["eng.1", "esp.1"]);
const fpl = new FplProvider(fetchJson);
const GW15 = [new Date("2026-12-12T00:00:00Z"), new Date("2026-12-14T23:59:59Z")] as const;

describe("providers", () => {
  it("providers_normalize_same_fixture_to_same_key", async () => {
    const a = (await espn.getFixtures(...GW15)).filter((f) => f.league === "eng.1");
    const b = await fpl.getFixtures(...GW15);
    expect(a).toHaveLength(10);
    expect(b).toHaveLength(10);
    expect(new Set(a.map((f) => f.key))).toEqual(new Set(b.map((f) => f.key)));
    const derby = a.find((f) => f.key.startsWith("arsenal|bournemouth|"))!;
    expect(derby.status).toBe("finished");
    expect(derby.score90).toEqual({ home: 4, away: 1 });
    // ESPN says "MAN"/"MNC", FPL says "MUN"/"MCI": both become one canonical key.
    expect(a.some((f) => f.key.includes("manchester-city"))).toBe(true);
  });

  it("replay_provider_serves_recorded_match", async () => {
    const [fx] = (await espn.getFixtures(...GW15)).filter((f) => f.key.startsWith("arsenal|bournemouth|"));
    const players = (await espn.getPlayerStats(fx.providerIds.espn))!;
    const ode = players.find((p) => p.name === "Martin Ødegaard")!;
    expect(ode).toMatchObject({ teamKey: "arsenal", goals: 2, penaltyGoals: 1, started: true, played: true });
    expect(players.find((p) => p.name === "Kai Havertz")).toMatchObject({ goals: 1, penaltyGoals: 1 });
    const stats = (await espn.getMatchStats(fx.providerIds.espn))!;
    const ars = stats.teams.find((t) => t.teamKey === "arsenal")!;
    expect(ars.goals).toBe(4);
    expect(ars.corners).toBeGreaterThanOrEqual(0);
    expect(stats.events!.filter((e) => e.type === "goal" || e.type === "penalty_goal")).toHaveLength(5);

    const [ffx] = (await fpl.getFixtures(...GW15)).filter((f) => f.key === fx.key);
    const fp = (await fpl.getPlayerStats(ffx.providerIds.fpl))!;
    const fode = fp.find((p) => p.name.includes("Ødegaard"))!;
    expect(fode).toMatchObject({ teamKey: "arsenal", goals: 2, played: true });
    expect(fode.minutes).toBeGreaterThan(0);
    expect(fode.shots).toBeNull(); // FPL doesn't carry shots: that stat is single source
  });

  it("player_who_never_came_on_is_not_played", async () => {
    const [fx] = (await espn.getFixtures(...GW15)).filter((f) => f.key.startsWith("arsenal|bournemouth|"));
    const unused = (await espn.getPlayerStats(fx.providerIds.espn))!.find((p) => !p.started && !p.played);
    expect(unused).toBeDefined();
    expect(unused!.goals).toBe(0);
  });

  it("espn_and_fpl_names_link_for_every_player_who_played", async () => {
    // ESPN says "Bruno Fernandes", FPL "Bruno Borges Fernandes"; ESPN "Rayan", FPL lists the full
    // name with "Rayan" as the short name. Settlement must find the same player in both.
    const range = [new Date("2026-12-05T00:00:00Z"), new Date("2026-12-14T23:59:59Z")] as const;
    const fplFixtures = await fpl.getFixtures(...range);
    let linked = 0;
    const unlinked: string[] = [];
    for (const ef of (await espn.getFixtures(...range)).filter((f) => f.league === "eng.1")) {
      const pf = fplFixtures.find((f) => f.key === ef.key)!;
      const fp = (await fpl.getPlayerStats(pf.providerIds.fpl))!;
      for (const ep of (await espn.getPlayerStats(ef.providerIds.espn))!.filter((p) => p.played)) {
        const i = matchPlayer(fp.filter((p) => p.teamKey === ep.teamKey), { name: ep.name });
        if (i === undefined) {
          unlinked.push(`${ep.teamKey}: ${ep.name}`);
          continue;
        }
        const other = fp.filter((p) => p.teamKey === ep.teamKey)[i];
        // Same player: both sources agree on what happened.
        expect({ who: ep.name, goals: other.goals, red: other.red, played: other.played }).toEqual({ who: ep.name, goals: ep.goals, red: ep.red, played: true });
        linked++;
      }
    }
    expect(unlinked).toEqual([]);
    expect(linked).toBeGreaterThan(500);
  });

  it("fpl_squads_come_from_one_request", async () => {
    // Every Premier League player, with FPL's short name, from the bootstrap alone (no per-match calls).
    const calls: string[] = [];
    const counting = new FplProvider(async (url, o) => (calls.push(url), fetchJson(url, o)));
    const squad = await counting.squads();
    expect(calls.filter((u) => !u.includes("bootstrap-static"))).toEqual([]);
    expect(squad.length).toBeGreaterThan(500);
    expect(squad.find((x) => x.name === "Bukayo Saka")).toMatchObject({ teamKey: "arsenal", shortName: "Saka" });
  });

  it("future_fixture_lists_are_cached_longer", async () => {
    // Today's and past days change minute to minute; future days rarely do.
    const ttls: Record<string, number | undefined> = {};
    const p = new EspnProvider(async (url, o) => ((ttls[url.slice(-8)] = o?.ttlMs), { events: [] }), ["eng.1"]);
    const now = new Date();
    await p.getFixtures(now, new Date(now.getTime() + 3 * 86_400_000));
    const days = Object.keys(ttls).sort();
    expect(ttls[days[0]]).toBe(60_000);
    expect(ttls[days.at(-1)!]).toBe(600_000);
  });

  it("la_liga_comes_from_espn_only", async () => {
    const laliga = (await espn.getFixtures(new Date("2026-12-13T00:00:00Z"), new Date("2026-12-13T23:59:59Z"))).filter((f) => f.league === "esp.1");
    expect(laliga.length).toBeGreaterThan(0);
    expect(fpl.leagues).toEqual(["eng.1"]);
  });
});

describe("extra time", () => {
  // A cup tie: 1-1 after 90 minutes, 2-1 after extra time. Same shape as ESPN's live API.
  const goal = (min: number, period: number, team: string, name: string) => ({
    type: { text: "Goal" }, clock: { displayValue: `${min}'` }, period: { number: period },
    team: { displayName: team }, participants: [{ athlete: { displayName: name } }],
  });
  const comp = {
    date: "2026-12-16T20:00:00Z",
    status: { type: { name: "STATUS_FINAL_AET" } },
    competitors: [
      { homeAway: "home", score: "2", team: { displayName: "Arsenal" } },
      { homeAway: "away", score: "1", team: { displayName: "Chelsea" } },
    ],
  };
  const summary = {
    header: { id: "1", competitions: [comp] }, boxscore: { teams: [] }, rosters: [],
    keyEvents: [goal(30, 1, "Arsenal", "Bukayo Saka"), goal(80, 2, "Chelsea", "Cole Palmer"), goal(105, 3, "Arsenal", "Kai Havertz")],
  };
  const fake: FetchJson = async (url) =>
    url.includes("/summary") ? summary : url.includes("/scoreboard") ? { events: [{ id: "1", date: comp.date, competitions: [comp] }] } : undefined;
  const cup = new EspnProvider(fake, ["eng.1"]);

  it("extra_time_goals_are_left_out_of_the_90_minute_score", async () => {
    const f = (await cup.getFixture("eng.1:1"))!;
    expect(f.wentToExtraTime).toBe(true);
    expect(f.score90).toEqual({ home: 1, away: 1 });
  });

  it("scoreboard_cannot_split_extra_time_so_gives_no_score", async () => {
    const [f] = await cup.getFixtures(new Date("2026-12-16T00:00:00Z"), new Date("2026-12-16T23:59:59Z"));
    expect(f.wentToExtraTime).toBe(true);
    expect(f.score90).toBeUndefined();
  });

  it("delayed_kickoff_is_not_postponed", async () => {
    // A late start still gets played: it must never void markets the way a postponement does.
    const delayed = { ...comp, status: { type: { name: "STATUS_DELAYED" } } };
    const p = new EspnProvider(async (url) => (url.includes("/scoreboard") ? { events: [{ id: "1", date: comp.date, competitions: [delayed] }] } : undefined), ["eng.1"]);
    const [f] = await p.getFixtures(new Date("2026-12-16T00:00:00Z"), new Date("2026-12-16T23:59:59Z"));
    expect(f.status).toBe("scheduled");
  });

  it("events_keep_their_period", async () => {
    const m = (await cup.getMatchStats("eng.1:1"))!;
    expect(m.events!.map((e) => [e.minute, e.period, e.playerName])).toEqual([[30, 1, "Bukayo Saka"], [80, 2, "Cole Palmer"], [105, 3, "Kai Havertz"]]);
  });
});

describe("entity index", () => {
  it("resolveTeam_handles_nicknames", () => {
    const idx = new EntityIndex([]);
    const top = (n: string) => idx.resolveTeam(n)[0]?.key;
    expect(top("Barca")).toBe("barcelona");
    expect(top("Man City")).toBe("manchester-city");
    expect(top("man u")).toBe("manchester-united");
    expect(top("Spurs")).toBe("tottenham-hotspur");
    expect(top("PSG")).toBe("paris-saint-germain");
    expect(top("Gunners")).toBe("arsenal");
    expect(idx.resolveTeam("Hogwarts")).toEqual([]);
  });

  it("resolvePlayer_returns_two_candidates_for_shared_surname", async () => {
    const idx = new EntityIndex(await buildPlayerDirectory(fpl, espn, new Date("2026-12-13T12:00:00Z")));
    const kamara = idx.resolvePlayer("Kamara", new Date("2026-12-13T12:00:00Z"));
    expect(kamara.length).toBeGreaterThanOrEqual(2);
    expect(new Set(kamara.map((c) => c.teamKey))).toEqual(new Set(["aston-villa", "hull-city"]));
    const saka = idx.resolvePlayer("saka", new Date("2026-12-13T12:00:00Z"));
    expect(saka[0]).toMatchObject({ name: "Bukayo Saka", teamKey: "arsenal" });
    expect(idx.resolvePlayer("Ödegaard", new Date())[0].name).toBe("Martin Ødegaard"); // accents don't matter
  });
});

describe("rate limit", () => {
  it("rate_limit_never_exceeded_in_burst", async () => {
    let t = 0;
    const limiter = new RateLimiter(2, 4, () => t, async (ms) => void (t += ms));
    const stamps: number[] = [];
    for (let i = 0; i < 20; i++) {
      await limiter.acquire();
      stamps.push(t);
    }
    // Any 1-second window holds at most burst + rate calls.
    for (const s of stamps) expect(stamps.filter((x) => x >= s && x < s + 1000).length).toBeLessThanOrEqual(6);
    expect(stamps[19]).toBeGreaterThanOrEqual(7_500); // 16 calls past the burst at 2 per second
  });
});
