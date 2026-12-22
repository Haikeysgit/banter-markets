// Runtime configuration. Production refuses to start without its database and keys.
import { fileURLToPath } from "node:url";
import { z } from "zod";

/** The repo root, so local paths work whichever folder the server starts from. */
const ROOT = new URL("../../", import.meta.url);
const fromRoot = (p: string) => fileURLToPath(new URL(p, ROOT));

const Env = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(8787),
  DATABASE_URL: z.string().min(1).optional(),
  BANTER_DATA_DIR: z.string().default(fromRoot(".data")),
  BANTER_KEYS: z.string().min(1).optional(),
  DEPLOYMENTS_FILE: z.string().default(fromRoot("deployments/testnet.json")),
  /** The built web app to serve from this origin in production (web/dist); off when missing. */
  WEB_DIST: z.string().default(fromRoot("web/dist")),
  /**
   * How many proxies sit in front of the server (a host's load balancer is one). Rate limits are per
   * visitor address: with this wrong, everyone shares one, or a visitor can pretend to be others.
   */
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).optional(),
  /** Where the web app is served; passkeys are bound to this site. */
  WEB_ORIGIN: z.string().url().default("http://localhost:5173"),
});

export type Config = {
  env: "development" | "test" | "production";
  port: number;
  databaseUrl?: string;
  dataDir: string;
  /** Operator keys as JSON (production). Locally they come from .data/keys.json. */
  keysJson?: string;
  deploymentsFile: string;
  proxyHops: number;
  webOrigin: string;
  webDist?: string;
  /** WebAuthn relying party id: the web app's host name. */
  rpId: string;
};

export function loadConfig(raw: Record<string, string | undefined> = process.env): Config {
  // "KEY=" with nothing after it (a copied .env.example) means the same as leaving it out.
  const e = Env.parse(Object.fromEntries(Object.entries(raw).filter(([, v]) => v !== undefined && v.trim() !== "")));
  if (e.NODE_ENV === "production") {
    if (!e.DATABASE_URL) throw new Error("DATABASE_URL is required in production");
    if (!e.BANTER_KEYS) throw new Error("BANTER_KEYS is required in production");
    // Passkeys belong to this exact address: the wrong one here would lock everyone out later.
    if (!raw.WEB_ORIGIN?.trim()) throw new Error("WEB_ORIGIN is required in production: the https address people will open");
    const { protocol, hostname } = new URL(e.WEB_ORIGIN);
    if (protocol !== "https:" && hostname !== "localhost") throw new Error("WEB_ORIGIN must be an https address in production");
  }
  return {
    env: e.NODE_ENV,
    port: e.PORT,
    databaseUrl: e.DATABASE_URL,
    dataDir: e.BANTER_DATA_DIR,
    keysJson: e.BANTER_KEYS,
    deploymentsFile: e.DEPLOYMENTS_FILE,
    proxyHops: e.TRUST_PROXY_HOPS ?? (e.NODE_ENV === "production" ? 1 : 0),
    webOrigin: e.WEB_ORIGIN,
    webDist: e.NODE_ENV === "test" ? undefined : e.WEB_DIST,
    rpId: new URL(e.WEB_ORIGIN).hostname,
  };
}
