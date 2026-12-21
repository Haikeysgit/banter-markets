// Where `pnpm demo` keeps its own testnet keys and deployment, and the environment it starts the
// server with. Nothing in it is a secret anyone has to provide: keys are made fresh on first run.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type Deployment = { network: string; markets: string; usdc: string; house: string; resolver: string; sponsor: string };

/** The demo's own folder, apart from the hosted deployment's keys (.data/keys.json). */
export function demoPaths(root: string) {
  const dataDir = join(root, ".data", "demo");
  return { dataDir, keys: join(dataDir, "keys.json"), deployment: join(dataDir, "deployment.json"), webDist: join(root, "web", "dist") };
}

export function demoEnv(root: string, port: number): Record<string, string> {
  const p = demoPaths(root);
  return {
    NODE_ENV: "development",
    PORT: String(port),
    BANTER_DATA_DIR: p.dataDir,
    DEPLOYMENTS_FILE: p.deployment,
    WEB_DIST: p.webDist,
    // One origin serves the app and the API, so passkeys bind to localhost.
    WEB_ORIGIN: `http://localhost:${port}`,
  };
}

/** The deployment an earlier run made, or undefined when there is none worth reusing. */
export function savedDeployment(file: string): Deployment | undefined {
  if (!existsSync(file)) return undefined;
  try {
    const d = JSON.parse(readFileSync(file, "utf8"));
    const complete = ["network", "markets", "usdc", "house", "resolver", "sponsor"].every((k) => typeof d[k] === "string" && d[k]);
    return complete ? d : undefined;
  } catch {
    return undefined;
  }
}
