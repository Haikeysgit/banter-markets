// What a live event refreshes on screen.
import { QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it } from "vitest";

import { applyEvent, keys } from "./data";
import type { LiveEvent } from "./sse";

let qc: QueryClient;
const all = { balance: keys.balance, ledger: keys.ledger, me: keys.me, matchday: keys.matchday, myBets: keys.myBets, circleMarkets: keys.markets("c1"), circles: keys.circles };
beforeEach(() => {
  qc = new QueryClient();
  for (const k of Object.values(all)) qc.setQueryData(k, []);
  qc.setQueryData(keys.me, { user: { handle: "ada" } });
});
const ev = (type: string, channel: string, data: unknown = {}): LiveEvent => ({ id: "b-1", channel, type, data });
const stale = () => Object.entries(all).flatMap(([name, k]) => (qc.getQueryState(k)?.isInvalidated ? [name] : []));

describe("live events", () => {
  it("coming_back_after_a_gap_refreshes_everything_that_moves", () => {
    applyEvent(qc, ev("snapshot", "global"));
    expect(stale()).toEqual(expect.arrayContaining(["balance", "ledger", "me", "matchday", "myBets", "circles"]));
    applyEvent(qc, ev("snapshot", "circle:c1", { messages: [{ id: "m1" }] }));
    expect(stale()).toContain("circleMarkets");
    expect(qc.getQueryData(keys.messages("c1"))).toEqual([{ id: "m1" }]);
  });

  it("a_friends_bet_moves_the_odds_not_my_balance", () => {
    applyEvent(qc, ev("bet", "circle:c1", { handle: "tunde" }));
    expect(stale()).toContain("circleMarkets");
    expect(stale()).not.toContain("balance");
    applyEvent(qc, ev("bet", "circle:c1", { handle: "ada" }));
    expect(stale()).toContain("balance");
  });

  it("being_paid_updates_my_balance_wherever_i_am", () => {
    applyEvent(qc, ev("paid", "global", { marketId: "m1" }));
    expect(stale()).toEqual(expect.arrayContaining(["balance", "ledger"]));
  });
});
