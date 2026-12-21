import { describe, expect, it } from "vitest";

import { LiveStream } from "./sse";

/** Stands in for the browser's EventSource and records every URL it was opened with. */
class FakeSource {
  static opened: FakeSource[] = [];
  listeners = new Map<string, ((e: MessageEvent) => void)[]>();
  onerror: (() => void) | null = null;
  closed = false;
  constructor(public url: string) {
    FakeSource.opened.push(this);
  }
  addEventListener(type: string, fn: (e: MessageEvent) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  close() {
    this.closed = true;
  }
  emit(type: string, id: string, data: object) {
    for (const fn of this.listeners.get(type) ?? []) fn(new MessageEvent(type, { data: JSON.stringify({ id, type, data }), lastEventId: id }));
  }
}

describe("live stream", () => {
  it("sse_client_resends_last_event_id", async () => {
    FakeSource.opened = [];
    const got: string[] = [];
    const timers: (() => void)[] = [];
    const live = new LiveStream({ Source: FakeSource as never, onEvent: (e) => got.push(`${e.type}:${e.id}`), schedule: (fn) => void timers.push(fn) });
    live.setChannels(["global"]);
    expect(FakeSource.opened[0].url).toBe("/api/stream?channels=global");
    FakeSource.opened[0].emit("message", "5", { body: "hi" });
    FakeSource.opened[0].emit("odds", "6", { yesBps: 6200 });
    expect(got).toEqual(["message:5", "odds:6"]);

    // Opening a circle: the new stream picks up right after event 6, nothing missed or repeated.
    live.setChannels(["global", "circle:abc"]);
    expect(FakeSource.opened[0].closed).toBe(true);
    expect(FakeSource.opened[1].url).toBe("/api/stream?channels=global%2Ccircle%3Aabc&lastEventId=6");

    // A dropped connection reconnects from the last event too.
    FakeSource.opened[1].emit("bet", "7", {});
    FakeSource.opened[1].onerror?.();
    expect(FakeSource.opened[1].closed).toBe(true);
    timers.shift()!();
    expect(FakeSource.opened[2].url).toBe("/api/stream?channels=global%2Ccircle%3Aabc&lastEventId=7");
  });

  it("same_channels_do_not_reconnect", () => {
    FakeSource.opened = [];
    const live = new LiveStream({ Source: FakeSource as never, onEvent: () => {}, schedule: () => {} });
    live.setChannels(["global", "circle:abc"]);
    live.setChannels(["circle:abc", "global"]);
    expect(FakeSource.opened).toHaveLength(1);
  });
});
