// Checks CI runs on every push (`pnpm guard`):
// - no secret in any tracked file, in the project's history, or in the built web app (AC16);
// - BanterAI's code can't reach anything that signs or sends a transaction (AC12);
// - the contract in the repo is the one the deployment file says is live.
// Prints where a problem is, never the secret itself.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const git = (...args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 30 });

/** CRC16-XModem, which ends every Stellar key: tells a real secret from 56 letters in a row. */
function isStellarSecret(s) {
  const abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const c of s) bits += abc.indexOf(c).toString(2).padStart(5, "0");
  const bytes = bits.match(/.{8}/g).map((b) => parseInt(b, 2));
  let crc = 0;
  for (const b of bytes.slice(0, 33)) {
    crc ^= b << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return bytes[0] === 18 << 3 && bytes[33] === (crc & 0xff) && bytes[34] === crc >> 8;
}

const SECRETS = [
  ["Stellar secret key", /\bS[A-Z2-7]{55}\b/g, isStellarSecret],
  ["Groq key", /\bgsk_[A-Za-z0-9]{20,}/g],
  ["Google key", /\bAIza[A-Za-z0-9_-]{30,}/g],
  ["OpenAI or Anthropic key", /\bsk-[A-Za-z0-9_-]{20,}/g],
  ["GitHub token", /\bgh[pousr]_[A-Za-z0-9]{30,}/g],
  ["AWS key", /\bAKIA[A-Z0-9]{16}\b/g],
  ["private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/g],
  ["database password", /\bpostgres(?:ql)?:\/\/[^\s:@/"'`]+:([^\s@"'`]+)@(?!localhost|127\.0\.0\.1|postgres[:/])/g, (m) => !/\$\{|<|\*{3}|password/i.test(m)],
];
export function findSecrets(text) {
  return SECRETS.flatMap(([name, re, real]) => [...text.matchAll(re)].filter((m) => !real || real(m[0])).map((m) => ({ name, line: text.slice(0, m.index).split("\n").length })));
}

const problems = [];
const read = (p) => readFileSync(p, "utf8");

function checkSecrets() {
  const tracked = git("ls-files", "-z").split("\0").filter(Boolean);
  for (const f of tracked) {
    if (/(^|\/)\.env($|\.(?!example))/.test(f) || /(^|\/)keys\.json$/.test(f)) problems.push(`${f}: this file must never be committed`);
    const p = join(ROOT, f);
    if (!existsSync(p) || statSync(p).size > 20_000_000) continue;
    for (const s of findSecrets(read(p))) problems.push(`${f}:${s.line}: ${s.name}`);
  }
  const dist = join(ROOT, "web/dist");
  if (existsSync(dist)) {
    for (const f of readdirSync(dist, { recursive: true })) {
      const p = join(dist, f);
      if (statSync(p).isFile()) for (const s of findSecrets(read(p))) problems.push(`web/dist/${f}: ${s.name} in the built app`);
    }
  }
  // The repo goes public with its history, so an old commit counts as much as today's files.
  let commit = "";
  for (const line of git("log", "-p", "--all", "--no-color", "--format=commit %H").split("\n")) {
    if (line.startsWith("commit ")) commit = line.slice(7, 15);
    else if (line.startsWith("+")) for (const s of findSecrets(line)) problems.push(`commit ${commit}: ${s.name} in its history`);
  }
}

/** Everything a file imports from this repo at runtime, followed all the way down (types don't count). */
function reaches(file, seen = new Map(), from = undefined) {
  if (seen.has(file)) return seen;
  seen.set(file, from);
  const src = read(file).replace(/^\s*import type[^;]*;/gm, "");
  for (const m of src.matchAll(/^\s*(?:import|export)\s([^;]*?)from\s+"(\.[^"]+)"/gm)) {
    const names = m[1].trim();
    if (/^\{/.test(names) && names.replace(/[{}]/g, "").split(",").filter((n) => n.trim()).every((n) => /^\s*type\s/.test(n))) continue;
    const target = resolve(dirname(file), m[2].replace(/\.js$/, ".ts"));
    if (existsSync(target)) reaches(target, seen, file);
  }
  return seen;
}

function checkAgentHasNoKeys() {
  const agent = join(ROOT, "server/src/agent");
  const banned = ["sponsor", "invoke", "lanes", "network", "keys", "smartAccount", "markets"].map((n) => join(ROOT, `server/src/chain/${n}.ts`));
  for (const f of readdirSync(agent).filter((x) => x.endsWith(".ts"))) {
    const seen = reaches(join(agent, f));
    for (const b of banned) {
      if (!seen.has(b)) continue;
      const path = [];
      for (let at = b; at; at = seen.get(at)) path.unshift(relative(ROOT, at).replaceAll("\\", "/"));
      problems.push(`BanterAI can reach a signer: ${path.join(" -> ")}`);
    }
  }
}

function checkContract() {
  const wasm = createHash("sha256").update(readFileSync(join(ROOT, "contracts/markets/markets.wasm"))).digest("hex");
  const live = JSON.parse(read(join(ROOT, "deployments/testnet.json"))).wasmHash;
  if (wasm !== live) problems.push(`contracts/markets/markets.wasm is ${wasm.slice(0, 12)}…, but deployments/testnet.json says ${live.slice(0, 12)}… is live`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  checkSecrets();
  checkAgentHasNoKeys();
  checkContract();
  if (problems.length) {
    console.error([...new Set(problems)].join("\n"));
    process.exit(1);
  }
  console.log("No secrets, BanterAI has no way to sign, and the contract matches the deployment.");
}
