import { afterEach, describe, expect, it } from "vitest";

import { Hub } from "../src/stream/hub.js";
import { ADDR_A, ADDR_B, register, testApp } from "./helpers.js";

describe("hub", () => {
  it("reconnect_with_last_event_id_replays_missed_events", () => {
    const hub = new Hub("boot1");
    const a = hub.publish("circle:1", { type: "message", data: { n: 1 } });
    hub.publish("circle:1", { type: "message", data: { n: 2 } });
    hub.publish("circle:1", { type: "message", data: { n: 3 } });
    const got: unknown[] = [];
    const sub = hub.subscribe(["circle:1"], a.id, (e) => got.push(e.data));
    expect(sub.needsSnapshot).toEqual([]);
    expect(sub.replay.map((e) => e.data)).toEqual([{ n: 2 }, { n: 3 }]);
    hub.publish("circle:1", { type: "message", data: { n: 4 } });
    expect(got).toEqual([{ n: 4 }]); // live events after the replay
    sub.unsubscribe();
    hub.publish("circle:1", { type: "message", data: { n: 5 } });
    expect(got).toEqual([{ n: 4 }]);
  });

  it("replay_merges_channels_in_publish_order", () => {
    const hub = new Hub("boot1");
    const first = hub.publish("global", { type: "odds", data: "g0" });
    hub.publish("circle:1", { type: "message", data: "c1" });
    hub.publish("global", { type: "odds", data: "g2" });
    const sub = hub.subscribe(["global", "circle:1"], first.id, () => {});
    expect(sub.replay.map((e) => e.data)).toEqual(["c1", "g2"]);
  });

  it("unknown_last_event_id_after_restart_asks_for_snapshot", () => {
    const hub = new Hub("boot2");
    hub.publish("circle:1", { type: "message", data: 1 });
    const sub = hub.subscribe(["circle:1", "global"], "boot1-7", () => {});
    expect(sub.needsSnapshot).toEqual(["circle:1", "global"]);
    expect(sub.replay).toEqual([]);
  });

  it("expired_last_event_id_asks_for_snapshot_only_where_events_were_lost", () => {
    const hub = new Hub("b", 3); // keep 3 events per channel
    const first = hub.publish("circle:1", { type: "message", data: 0 });
    for (let i = 1; i <= 5; i++) hub.publish("circle:1", { type: "message", data: i });
    hub.publish("global", { type: "odds", data: "g" });
    const sub = hub.subscribe(["circle:1", "global"], first.id, () => {});
    expect(sub.needsSnapshot).toEqual(["circle:1"]); // events 1-2 fell out of the buffer
    expect(sub.replay.map((e) => e.data)).toEqual(["g"]);
  });

  it("fresh_connection_gets_a_snapshot_of_every_channel", () => {
    const hub = new Hub("b");
    const sub = hub.subscribe(["global"], undefined, () => {});
    expect(sub.needsSnapshot).toEqual(["global"]);
  });
});

describe("stream endpoint", () => {
  let t: Awaited<ReturnType<typeof testApp>> | undefined;
  afterEach(async () => {
    await t?.close();
    t = undefined;
  });

  it("stream_refuses_circles_you_are_not_in", async () => {
    t = await testApp();
    const owner = await register(t.app, "tunde", ADDR_A);
    const circle = (await t.app.inject({ method: "POST", url: "/api/circles", headers: { cookie: owner.cookie }, payload: { name: "Yaba Ballers" } })).json();
    const stranger = await register(t.app, "ada", ADDR_B);
    const res = await t.app.inject({ method: "GET", url: `/api/stream?channels=circle:${circle.id}`, headers: { cookie: stranger.cookie } });
    expect(res.statusCode).toBe(403);
    const anon = await t.app.inject({ method: "GET", url: `/api/stream?channels=circle:${circle.id}` });
    expect(anon.statusCode).toBe(401);
  });

  it("stream_rejects_unknown_channels", async () => {
    t = await testApp();
    const res = await t.app.inject({ method: "GET", url: "/api/stream?channels=admin" });
    expect(res.statusCode).toBe(400);
  });
});
