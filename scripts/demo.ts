// `pnpm demo`: run Banter Markets locally against Stellar testnet with nothing to set up.
// First run: fresh testnet keys in .data/demo/, funded from friendbot, test USD issued, and a
// fresh markets contract deployed from the committed wasm. Later runs reuse that deployment.
// Then it builds the web app and serves app and API together on one port.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { loadOrCreateKeys } from "../server/src/chain/keys.js";
import { demoEnv, demoPaths, savedDeployment } from "./lib/demoEnv.js";
import { deployAll, loadWasm } from "./lib/deployment.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const PORT = Number(process.env.PORT) || 8787;
const paths = demoPaths(ROOT);

function run(cmd: string, args: string[], env: Record<string, string> = {}): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { cwd: ROOT, stdio: "inherit", shell: process.platform === "win32", env: { ...process.env, ...env } });
    p.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} ${args.join(" ")} exited with ${code}`))));
    p.on("error", reject);
  });
}

console.log("Banter Markets demo, on Stellar testnet. Nothing here is real money.\n");

mkdirSync(paths.dataDir, { recursive: true });
const saved = savedDeployment(paths.deployment);
if (saved) {
  console.log(`Using your demo deployment from last time: markets contract ${saved.markets}\n`);
} else {
  console.log("First run: making fresh testnet keys and deploying your own contracts (about a minute).\n");
  const out = await deployAll(loadOrCreateKeys(paths.keys), loadWasm(ROOT));
  writeFileSync(paths.deployment, JSON.stringify(out, null, 2) + "\n");
  console.log(`\nDeployed. Markets contract ${out.markets}\n`);
}

if (!existsSync(`${paths.webDist}/index.html`) || process.argv.includes("--rebuild")) {
  console.log("Building the web app...");
  await run("pnpm", ["--filter", "@banter/web", "build"]);
}

console.log(`\nStarting. Open http://localhost:${PORT} and tap "Try the demo".\n`);
await run("pnpm", ["--filter", "@banter/server", "start"], demoEnv(ROOT, PORT));
