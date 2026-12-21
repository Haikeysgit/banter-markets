import { Keypair } from "@stellar/stellar-sdk";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";

import { testApp, wallets } from "./helpers.js";

// The web app runs at this origin in tests (config WEB_ORIGIN default).
const ORIGIN = "http://localhost:5173";
const RP_ID = "localhost";

let t: Awaited<ReturnType<typeof testApp>> | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
});

const b64url = (b: Buffer) => b.toString("base64url");

/** A phone's passkey: a P-256 key whose public point the smart account stores. */
function passkey() {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" });
  const raw = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, "base64url"), Buffer.from(jwk.y!, "base64url")]);
  const credentialId = b64url(Buffer.from("cred-" + Math.random()));
  /** What navigator.credentials.get returns for a challenge, signed like a real authenticator. */
  const assert = (challenge: string, opts: { origin?: string; rpId?: string; flags?: number } = {}) => {
    const authenticatorData = Buffer.concat([createHash("sha256").update(opts.rpId ?? RP_ID).digest(), Buffer.from([opts.flags ?? 0x05]), Buffer.from([0, 0, 0, 1])]);
    const clientDataJSON = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge, origin: opts.origin ?? ORIGIN }));
    const signed = Buffer.concat([authenticatorData, createHash("sha256").update(clientDataJSON).digest()]);
    const signature = sign("sha256", signed, { key: privateKey, dsaEncoding: "der" });
    return { authenticatorData: b64url(authenticatorData), clientDataJSON: b64url(clientDataJSON), signature: b64url(signature) };
  };
  return { publicKey: raw.toString("hex"), credentialId, assert };
}

async function challenge(app: NonNullable<typeof t>["app"]) {
  const res = await app.inject({ method: "POST", url: "/api/accounts/challenge" });
  expect(res.statusCode).toBe(200);
  return res.json().challenge as string;
}

const cookieOf = (res: { cookies: { name: string; value: string }[] }) => {
  const c = res.cookies.find((x) => x.name === "banter_session");
  return c && c.value ? `banter_session=${c.value}` : "";
};

describe("wallets and sign-in", () => {
  it("register_deploys_a_wallet_for_the_signer", async () => {
    t = await testApp();
    const pk = passkey();
    const res = await t.app.inject({ method: "POST", url: "/api/accounts/register", payload: { handle: "ada", signer: { kind: "passkey", publicKey: pk.publicKey, credentialId: pk.credentialId } } });
    expect(res.statusCode).toBe(201);
    const deployed = wallets.deployed.at(-1)!;
    expect(deployed).toEqual({ kind: "passkey", publicKey: pk.publicKey, credentialId: pk.credentialId });
    expect(res.json().user).toMatchObject({ handle: "ada", signerKind: "passkey", accountAddress: wallets.addressOf(pk.publicKey) });
    expect(t.minted).toHaveLength(1); // the sign-up $1,000
  });

  it("register_rejects_malformed_signers", async () => {
    t = await testApp();
    for (const signer of [
      { kind: "passkey", publicKey: "04ab", credentialId: "x" }, // not a 65-byte P-256 point
      { kind: "demo", publicKey: "zz" },
      { kind: "laser", publicKey: "00".repeat(32) },
    ]) {
      const res = await t.app.inject({ method: "POST", url: "/api/accounts/register", payload: { handle: "ada", signer } });
      expect(res.statusCode, JSON.stringify(signer)).toBe(400);
    }
    expect(wallets.deployed).toHaveLength(0);
  });

  it("login_with_demo_key", async () => {
    t = await testApp();
    const kp = Keypair.random();
    await t.app.inject({ method: "POST", url: "/api/accounts/register", payload: { handle: "ada", signer: { kind: "demo", publicKey: Buffer.from(kp.rawPublicKey()).toString("hex") } } });
    const c = await challenge(t.app);
    const res = await t.app.inject({
      method: "POST",
      url: "/api/accounts/login",
      payload: { kind: "demo", publicKey: Buffer.from(kp.rawPublicKey()).toString("hex"), challenge: c, signature: Buffer.from(kp.sign(Buffer.from(c, "base64url"))).toString("hex") },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().user.handle).toBe("ada");
    const me = await t.app.inject({ method: "GET", url: "/api/me", headers: { cookie: cookieOf(res) } });
    expect(me.json().user.handle).toBe("ada");
  });

  it("login_with_passkey_assertion", async () => {
    t = await testApp();
    const pk = passkey();
    await t.app.inject({ method: "POST", url: "/api/accounts/register", payload: { handle: "ada", signer: { kind: "passkey", publicKey: pk.publicKey, credentialId: pk.credentialId } } });
    const c = await challenge(t.app);
    const res = await t.app.inject({ method: "POST", url: "/api/accounts/login", payload: { kind: "passkey", credentialId: pk.credentialId, challenge: c, ...pk.assert(c) } });
    expect(res.statusCode).toBe(200);
    expect(res.json().user.handle).toBe("ada");
    expect(cookieOf(res)).not.toBe("");
    // A new device rebuilds the wallet signer from these (public, not secret).
    expect(res.json().user).toMatchObject({ signerPublicKey: pk.publicKey, credentialId: pk.credentialId });
  });

  it("login_refuses_bad_proofs", async () => {
    t = await testApp();
    const pk = passkey();
    const other = passkey();
    await t.app.inject({ method: "POST", url: "/api/accounts/register", payload: { handle: "ada", signer: { kind: "passkey", publicKey: pk.publicKey, credentialId: pk.credentialId } } });
    const login = (payload: object) => t!.app.inject({ method: "POST", url: "/api/accounts/login", payload });
    const fresh = () => challenge(t!.app);
    // A challenge we never issued.
    const made = b64url(Buffer.from("made-up-challenge-made-up-challe"));
    expect((await login({ kind: "passkey", credentialId: pk.credentialId, challenge: made, ...pk.assert(made) })).statusCode).toBe(401);
    // Signed for another website.
    let c = await fresh();
    expect((await login({ kind: "passkey", credentialId: pk.credentialId, challenge: c, ...pk.assert(c, { origin: "https://evil.example" }) })).statusCode).toBe(401);
    // Signed for another relying party.
    c = await fresh();
    expect((await login({ kind: "passkey", credentialId: pk.credentialId, challenge: c, ...pk.assert(c, { rpId: "evil.example" }) })).statusCode).toBe(401);
    // No user verification (no Face ID / fingerprint).
    c = await fresh();
    expect((await login({ kind: "passkey", credentialId: pk.credentialId, challenge: c, ...pk.assert(c, { flags: 0x01 }) })).statusCode).toBe(401);
    // Someone else's key claiming this credential.
    c = await fresh();
    expect((await login({ kind: "passkey", credentialId: pk.credentialId, challenge: c, ...other.assert(c) })).statusCode).toBe(401);
    // A failed attempt burns its challenge: no second guess with the same one.
    expect((await login({ kind: "passkey", credentialId: pk.credentialId, challenge: c, ...pk.assert(c) })).statusCode).toBe(401);
    // The real thing works once; the same challenge can't be used twice.
    c = await fresh();
    expect((await login({ kind: "passkey", credentialId: pk.credentialId, challenge: c, ...pk.assert(c) })).statusCode).toBe(200);
    expect((await login({ kind: "passkey", credentialId: pk.credentialId, challenge: c, ...pk.assert(c) })).statusCode).toBe(401);
  });

  it("challenge_expires_after_5_minutes", async () => {
    t = await testApp();
    const kp = Keypair.random();
    await t.app.inject({ method: "POST", url: "/api/accounts/register", payload: { handle: "ada", signer: { kind: "demo", publicKey: Buffer.from(kp.rawPublicKey()).toString("hex") } } });
    const c = await challenge(t.app);
    t.clock.now = new Date(t.clock.now.getTime() + 5 * 60_000 + 1000);
    const res = await t.app.inject({
      method: "POST",
      url: "/api/accounts/login",
      payload: { kind: "demo", publicKey: Buffer.from(kp.rawPublicKey()).toString("hex"), challenge: c, signature: Buffer.from(kp.sign(Buffer.from(c, "base64url"))).toString("hex") },
    });
    expect(res.statusCode).toBe(401);
  });

  it("logout_ends_the_session", async () => {
    t = await testApp();
    const kp = Keypair.random();
    const reg = await t.app.inject({ method: "POST", url: "/api/accounts/register", payload: { handle: "ada", signer: { kind: "demo", publicKey: Buffer.from(kp.rawPublicKey()).toString("hex") } } });
    const cookie = cookieOf(reg);
    expect((await t.app.inject({ method: "POST", url: "/api/accounts/logout", headers: { cookie } })).statusCode).toBe(204);
    expect((await t.app.inject({ method: "GET", url: "/api/me", headers: { cookie } })).statusCode).toBe(401);
  });
});
