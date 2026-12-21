import { buildApp, type AppDeps } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { createDb } from "../src/db/client.js";

export const ADDR_A = "CDA6POREAZIKWXTPUGKQJHIXJNDLU672D4KK2COHQNHHWJE2QJLH7ZFV";
export const ADDR_B = "CCNCYR3HAXGBDKMGRXKHDKE3IJQS2XITRZWVK6LH3CADPWSZ42SDFL56";

/** A fresh app on an in-memory database, a fake chain and a controllable clock. */
export async function testApp(opts: { agent?: AppDeps["agent"] } = {}) {
  const { db, close } = await createDb({ memory: true });
  const minted: { to: string; amount: bigint }[] = [];
  const clock = { now: new Date("2026-12-21T12:00:00Z") };
  const app = buildApp({
    db,
    config: loadConfig({ NODE_ENV: "test" }),
    chain: {
      async mintTestUsd(to, amount) {
        minted.push({ to, amount });
        return `fakehash${minted.length}`;
      },
    },
    now: () => clock.now,
    agent: opts.agent,
  });
  return { app, db, minted, clock, close: async () => (await app.close(), await close()) };
}

/** Register and return the session cookie header for later requests. */
export async function register(app: Awaited<ReturnType<typeof testApp>>["app"], handle: string, accountAddress: string) {
  const res = await app.inject({
    method: "POST",
    url: "/api/accounts/register",
    payload: { handle, accountAddress, signerKind: "passkey" },
  });
  const cookie = res.cookies.find((c) => c.name === "banter_session");
  return { res, cookie: cookie ? `banter_session=${cookie.value}` : "" };
}
