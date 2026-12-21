// Testnet operator keys. Generated on first run into git-ignored .data/keys.json (owner-only
// permissions) and never committed. Testnet only: these hold free test tokens, nothing real.
import { Keypair } from "@stellar/stellar-sdk";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

export type Role = "admin" | "house" | "resolver" | "sponsor" | "issuer";
const ROLES: Role[] = ["admin", "house", "resolver", "sponsor", "issuer"];

export const KEYS_FILE = resolve(process.env.BANTER_DATA_DIR ?? ".data", "keys.json");

export function loadOrCreateKeys(file = KEYS_FILE): Record<Role, Keypair> {
  let secrets: Partial<Record<Role, string>> = {};
  if (existsSync(file)) secrets = JSON.parse(readFileSync(file, "utf8"));
  let changed = false;
  for (const role of ROLES) {
    if (!secrets[role]) {
      secrets[role] = Keypair.random().secret();
      changed = true;
    }
  }
  if (changed) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(secrets, null, 2), { mode: 0o600 });
    try {
      chmodSync(file, 0o600);
    } catch {
      // Windows ignores POSIX modes; the folder is git-ignored either way.
    }
  }
  return Object.fromEntries(ROLES.map((r) => [r, Keypair.fromSecret(secrets[r]!)])) as Record<
    Role,
    Keypair
  >;
}
