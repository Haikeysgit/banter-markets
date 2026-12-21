import { xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";

import { decodeI128, decodePrice, sideScVal, outcomeScVal } from "../src/chain/markets.js";
import reads from "./fixtures/rpc-reads.json" with { type: "json" };

describe("contract client decoding (recorded from testnet)", () => {
  it("quote_decodes_i128", () => {
    expect(decodeI128(xdr.ScVal.fromXDR(reads.i128Shares, "base64"))).toBe(199_009_900n);
  });

  it("price_decodes_to_yes_no_summing_to_10000", () => {
    const p = decodePrice(xdr.ScVal.fromXDR(reads.priceBpsMarketA, "base64"));
    expect(p.yes + p.no).toBe(10_000);
    expect(p).toEqual({ yes: 4949, no: 5051 });
  });

  it("enum_args_encode_as_the_contract_expects", () => {
    expect(sideScVal("yes").toXDR("base64")).toBe(xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Yes")]).toXDR("base64"));
    expect(outcomeScVal("void").toXDR("base64")).toBe(xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Void")]).toXDR("base64"));
  });
});
