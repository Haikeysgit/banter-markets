// Runtime configuration. Production refuses to start without its database and keys.
import { z } from "zod";

const Env = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(8787),
  DATABASE_URL: z.string().min(1).optional(),
  BANTER_DATA_DIR: z.string().default(".data"),
  BANTER_KEYS: z.string().min(1).optional(),
  DEPLOYMENTS_FILE: z.string().default("deployments/testnet.json"),
});

export type Config = {
  env: "development" | "test" | "production";
  port: number;
  databaseUrl?: string;
  dataDir: string;
  /** Operator keys as JSON (production). Locally they come from .data/keys.json. */
  keysJson?: string;
  deploymentsFile: string;
};

export function loadConfig(raw: Record<string, string | undefined> = process.env): Config {
  // "KEY=" with nothing after it (a copied .env.example) means the same as leaving it out.
  const e = Env.parse(Object.fromEntries(Object.entries(raw).filter(([, v]) => v !== undefined && v.trim() !== "")));
  if (e.NODE_ENV === "production") {
    if (!e.DATABASE_URL) throw new Error("DATABASE_URL is required in production");
    if (!e.BANTER_KEYS) throw new Error("BANTER_KEYS is required in production");
  }
  return {
    env: e.NODE_ENV,
    port: e.PORT,
    databaseUrl: e.DATABASE_URL,
    dataDir: e.BANTER_DATA_DIR,
    keysJson: e.BANTER_KEYS,
    deploymentsFile: e.DEPLOYMENTS_FILE,
  };
}
