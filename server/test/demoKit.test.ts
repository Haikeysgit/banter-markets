// `pnpm demo` (spec, "Local run without secrets"): a judge clones the repo and runs one command.
// It must ask for nothing secret, never touch the hosted deployment's keys or ids, and reuse
// its own deployment on the next run.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { demoEnv, demoPaths, savedDeployment } from "../../scripts/lib/demoEnv.js";
import { loadConfig } from "../src/config.js";

const ROOT = join(tmpdir(), "banter-root");
const SECRET_NAMES = /KEY|SECRET|TOKEN|PASSWORD|DATABASE_URL|BANTER_KEYS/i;

describe("pnpm demo", () => {
  it("demo_env_has_no_secrets_and_its_own_data", () => {
    const env = demoEnv(ROOT, 8787);
    expect(Object.keys(env).filter((k) => SECRET_NAMES.test(k))).toEqual([]);
    const p = demoPaths(ROOT);
    expect(env.BANTER_DATA_DIR).toBe(p.dataDir);
    expect(env.DEPLOYMENTS_FILE).toBe(p.deployment);
    // Its own folder: the hosted deployment's keys (.data/keys.json) and ids stay untouched.
    expect(p.dataDir).toBe(join(ROOT, ".data", "demo"));
    expect(p.deployment).not.toBe(join(ROOT, "deployments", "testnet.json"));
    expect(env.WEB_ORIGIN).toBe("http://localhost:8787");
  });

  it("server_starts_from_the_demo_env_alone", () => {
    // No LLM key, no database URL, no operator keys: the server's config still loads.
    const c = loadConfig({ ...demoEnv(ROOT, 8787) });
    expect(c.env).toBe("development");
    expect(c.keysJson).toBeUndefined();
    expect(c.databaseUrl).toBeUndefined();
    expect(c.rpId).toBe("localhost");
    expect(c.webDist).toBe(join(ROOT, "web", "dist"));
  });

  it("an_earlier_deployment_is_reused_only_when_complete", () => {
    const dir = mkdtempSync(join(tmpdir(), "banter-demo-"));
    const f = join(dir, "deployment.json");
    expect(savedDeployment(f)).toBeUndefined(); // first run
    writeFileSync(f, "{ not json");
    expect(savedDeployment(f)).toBeUndefined();
    writeFileSync(f, JSON.stringify({ markets: "CA", usdc: "CB" }));
    expect(savedDeployment(f)).toBeUndefined(); // missing the house
    const full = { network: "testnet", markets: "CA", usdc: "CB", house: "GH", resolver: "GR", sponsor: "GS" };
    writeFileSync(f, JSON.stringify(full));
    expect(savedDeployment(f)).toMatchObject(full);
  });
});
