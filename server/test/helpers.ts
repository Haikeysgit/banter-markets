import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { createHash } from "node:crypto";

import type { SignerInput } from "../src/accounts/signers.js";
import { buildApp, type AppDeps } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { createDb } from "../src/db/client.js";

export const ADDR_A = "CDA6POREAZIKWXTPUGKQJHIXJNDLU672D4KK2COHQNHHWJE2QJLH7ZFV";
export const ADDR_B = "CCNCYR3HAXGBDKMGRXKHDKE3IJQS2XITRZWVK6LH3CADPWSZ42SDFL56";

/**
 * Wallets the fake chain "deploys": each signer's account address is whatever a test assigned
 * to its public key, or a stable address derived from it.
 */
export const wallets = {
  deployed: [] as SignerInput[],
  assigned: new Map<string, string>(),
  addressOf(publicKey: string): string {
    return this.assigned.get(publicKey) ?? StrKey.encodeContract(createHash("sha256").update(publicKey).digest());
  },
  async create(signer: SignerInput): Promise<string> {
    this.deployed.push(signer);
    return this.addressOf(signer.publicKey);
  },
};

/** The fake chain for app tests: records mints, "deploys" wallets. */
export function testChain(minted: { to: string; amount: bigint }[] = []): AppDeps["chain"] {
  return {
    async mintTestUsd(to, amount) {
      minted.push({ to, amount });
      return `fakehash${minted.length}`;
    },
    createWallet: (signer) => wallets.create(signer),
  };
}

/** A fresh app on an in-memory database, a fake chain and a controllable clock. */
export async function testApp(opts: { agent?: AppDeps["agent"] } = {}) {
  const { db, close } = await createDb({ memory: true });
  wallets.deployed = [];
  wallets.assigned.clear();
  const minted: { to: string; amount: bigint }[] = [];
  const clock = { now: new Date("2026-12-21T12:00:00Z") };
  const app = buildApp({
    db,
    config: loadConfig({ NODE_ENV: "test" }),
    chain: testChain(minted),
    now: () => clock.now,
    agent: opts.agent,
  });
  return { app, db, minted, clock, close: async () => (await app.close(), await close()) };
}

/** Register with a fresh demo key whose wallet lands at `accountAddress`; returns the session cookie. */
export async function register(app: Awaited<ReturnType<typeof testApp>>["app"], handle: string, accountAddress: string) {
  const kp = Keypair.random();
  const publicKey = Buffer.from(kp.rawPublicKey()).toString("hex");
  wallets.assigned.set(publicKey, accountAddress);
  const res = await app.inject({
    method: "POST",
    url: "/api/accounts/register",
    payload: { handle, signer: { kind: "demo", publicKey } },
  });
  const cookie = res.cookies.find((c) => c.name === "banter_session");
  return { res, cookie: cookie ? `banter_session=${cookie.value}` : "" };
}
