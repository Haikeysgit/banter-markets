import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import { loadConfig } from "../src/config.js";
import { ADDR_A, ADDR_B, register, testApp } from "./helpers.js";

const USD = 10_000_000n;
let t: Awaited<ReturnType<typeof testApp>> | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
});

describe("accounts", () => {
  it("register_rejects_duplicate_handle", async () => {
    t = await testApp();
    const first = await register(t!.app, "tunde", ADDR_A);
    expect(first.res.statusCode).toBe(201);
    expect(first.cookie).not.toBe("");
    const again = await register(t!.app, "Tunde", ADDR_B); // handles are case-insensitive
    expect(again.res.statusCode).toBe(409);
  });

  it("register_rejects_duplicate_account_address", async () => {
    t = await testApp();
    await register(t!.app, "tunde", ADDR_A);
    expect((await register(t!.app, "ada", ADDR_A)).res.statusCode).toBe(409);
  });

  it("register_validates_handle_and_address", async () => {
    t = await testApp();
    expect((await register(t!.app, "ab", ADDR_A)).res.statusCode).toBe(400);
    expect((await register(t!.app, "bad handle!", ADDR_A)).res.statusCode).toBe(400);
    expect((await register(t!.app, "tunde", "GABC")).res.statusCode).toBe(400);
  });

  it("register_grants_signup_test_dollars", async () => {
    t = await testApp();
    await register(t!.app, "tunde", ADDR_A);
    expect(t!.minted).toEqual([{ to: ADDR_A, amount: 1_000n * USD }]);
  });

  it("faucet_grants_once_per_day_for_real_users", async () => {
    t = await testApp();
    const { cookie } = await register(t!.app, "tunde", ADDR_A); // sign-up grant counts as today's
    const early = await t!.app.inject({ method: "POST", url: "/api/faucet", headers: { cookie } });
    expect(early.statusCode).toBe(429);
    expect(early.json().nextAt).toBe("2026-12-22T12:00:00.000Z");
    t!.clock.now = new Date("2026-12-22T12:00:00Z");
    const ok = await t!.app.inject({ method: "POST", url: "/api/faucet", headers: { cookie } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().hash).toBe("fakehash2");
    expect(t!.minted.length).toBe(2);
    const again = await t!.app.inject({ method: "POST", url: "/api/faucet", headers: { cookie } });
    expect(again.statusCode).toBe(429);
  });

  it("faucet_requires_a_session", async () => {
    t = await testApp();
    expect((await t!.app.inject({ method: "POST", url: "/api/faucet" })).statusCode).toBe(401);
  });

  it("limits_can_only_be_lowered", async () => {
    t = await testApp();
    const { cookie } = await register(t!.app, "tunde", ADDR_A);
    const patch = (payload: object) =>
      t!.app.inject({ method: "PATCH", url: "/api/me/limits", headers: { cookie }, payload });
    expect((await patch({ perBet: String(600n * USD) })).statusCode).toBe(400); // above $500
    const lowered = await patch({ perBet: String(100n * USD), daily: String(300n * USD) });
    expect(lowered.statusCode).toBe(200);
    expect(lowered.json()).toEqual({ perBet: String(100n * USD), daily: String(300n * USD) });
    expect((await patch({ perBet: String(200n * USD) })).statusCode).toBe(400); // never raised back
    expect((await patch({ daily: "0" })).statusCode).toBe(400);
    expect((await patch({ perBet: "12.5" })).statusCode).toBe(400);
  });
});

describe("config", () => {
  it("config_fails_fast_without_required_env_in_production", () => {
    expect(() => loadConfig({ NODE_ENV: "production" })).toThrow(/DATABASE_URL/);
    expect(() => loadConfig({ NODE_ENV: "production", DATABASE_URL: "postgres://x" })).toThrow(/BANTER_KEYS/);
    expect(() =>
      loadConfig({ NODE_ENV: "production", DATABASE_URL: "postgres://x", BANTER_KEYS: "{}" }),
    ).not.toThrow();
  });

  it("config_treats_empty_values_as_unset", () => {
    // A copied .env.example has "DATABASE_URL=" with nothing after it: that means "use local PGlite".
    const c = loadConfig({ DATABASE_URL: "", BANTER_KEYS: "", PORT: "" });
    expect(c.databaseUrl).toBeUndefined();
    expect(c.keysJson).toBeUndefined();
    expect(c.port).toBe(8787);
    expect(() => loadConfig({ NODE_ENV: "production", DATABASE_URL: "", BANTER_KEYS: "{}" })).toThrow(/DATABASE_URL/);
  });

  it("config_defaults_for_local_runs", () => {
    const c = loadConfig({});
    expect(c.port).toBe(8787);
    expect(c.databaseUrl).toBeUndefined();
    // Paths resolve from the repo root, whichever folder the server is started from.
    const root = new URL("../../", import.meta.url);
    expect(c.dataDir).toBe(fileURLToPath(new URL(".data", root)));
    expect(c.deploymentsFile).toBe(fileURLToPath(new URL("deployments/testnet.json", root)));
  });
});
