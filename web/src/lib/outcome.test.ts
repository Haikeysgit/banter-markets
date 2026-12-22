import { expect, it } from "vitest";

import type { MarketCard } from "./api";
import { outcomeFor } from "./outcome";

const m = (status: string, yes: [number, number], no: [number, number] = [0, 0]) =>
  ({ status, mine: { yes: { paidIn: String(yes[0]), payout: String(yes[1]) }, no: { paidIn: String(no[0]), payout: String(no[1]) } } }) as MarketCard;

it("says_what_a_settled_market_meant_for_you", () => {
  expect(outcomeFor(m("resolved_yes", [10, 19]))).toMatchObject({ kind: "won", got: 19n, net: 9n });
  expect(outcomeFor(m("resolved_no", [10, 19]))).toMatchObject({ kind: "lost", got: 0n, net: -10n });
  expect(outcomeFor(m("void", [10, 19]))).toMatchObject({ kind: "refunded", got: 10n, net: 0n });
  expect(outcomeFor(m("resolved_yes", [10, 19], [30, 60]))).toMatchObject({ kind: "lost", net: -21n }); // backed both, down overall
  expect(outcomeFor(m("open", [10, 19]))).toBeUndefined();
  expect(outcomeFor(m("resolved_yes", [0, 0]))).toBeUndefined(); // wasn't in it
});
