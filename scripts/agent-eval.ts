// Measures one LLM provider on the recorded chat phrasings (spec AC11: >= 90%).
//   pnpm agent:eval groq            (or gemini)
//   pnpm agent:eval groq --record   also saves the answers to fixtures/llm-replay.json for CI
//   pnpm agent:eval groq --model qwen/qwen3.8-27b   tries another model
// Keys come from server/.env. Requests are spaced out to stay inside free-tier limits.
import { existsSync, readFileSync, writeFileSync } from "node:fs";

import { LlmChain, providerFromEnv } from "../server/src/agent/llm.js";
import { matchesExpectation } from "../server/test/phrasingMatch.js";

const ENV = new URL("../server/.env", import.meta.url);
if (existsSync(ENV)) process.loadEnvFile(ENV);

const name = process.argv[2] as "groq" | "gemini";
const record = process.argv.includes("--record");
if (name !== "groq" && name !== "gemini") throw new Error("usage: agent-eval groq|gemini [--record]");
const spacingMs = Number(process.env.EVAL_SPACING_MS ?? (name === "groq" ? 2500 : 7000));

const phrasings = JSON.parse(readFileSync(new URL("../fixtures/phrasings.json", import.meta.url), "utf8")) as { text: string; expect: Record<string, unknown> | Record<string, unknown>[] }[];
const modelArg = process.argv.indexOf("--model");
// One model per run: --model, or the provider's first.
const provider = providerFromEnv(name, modelArg > 0 ? { ...process.env, [name === "groq" ? "AGENT_MODEL_GROQ" : "AGENT_MODEL_GEMINI"]: process.argv[modelArg + 1] } : process.env)[0];
if (!provider) throw new Error(`no ${name} key in server/.env`);

// Keep the raw answers (for recording) and HTTP failures (to see quota or model errors).
const answers: Record<string, string> = {};
let current = "";
let failures = 0;
let answered = 0;
const watching: typeof fetch = async (url, init) => {
  const res = await fetch(url, init);
  const copy = res.clone();
  if (!res.ok) {
    console.log(`  HTTP ${res.status}: ${(await copy.text()).slice(0, 200).replace(/\s+/g, " ")}`);
    // A wrong model name or key fails every request: stop instead of spending the whole run.
    if (++failures >= 3 && answered === 0) {
      console.log("first 3 requests failed; fix the model or key");
      process.exit(1);
    }
  } else {
    answered++;
    const body = await copy.json();
    answers[current] = name === "groq" ? body?.choices?.[0]?.message?.content : body?.candidates?.[0]?.content?.parts?.[0]?.text;
  }
  return res;
};
const chain = new LlmChain([provider], watching);

let right = 0;
const misses: string[] = [];
const started = Date.now();
for (const p of phrasings) {
  current = p.text;
  const got = await chain.parse(p.text, { userTz: "Africa/Lagos", nowUtc: new Date("2026-12-20T23:30:00Z") });
  if (matchesExpectation(got, p.expect)) right++;
  else misses.push(`  MISS "${p.text}"\n    want ${JSON.stringify(p.expect)}\n    got  ${JSON.stringify(got)}`);
  await new Promise((r) => setTimeout(r, spacingMs));
}
console.log(misses.join("\n"));
console.log(`${name} ${provider.model}: ${right}/${phrasings.length} = ${((100 * right) / phrasings.length).toFixed(1)}% in ${Math.round((Date.now() - started) / 1000)} s`);

if (record) {
  writeFileSync(new URL("../fixtures/llm-replay.json", import.meta.url), JSON.stringify({ provider: name, model: provider.model, answers }, null, 1) + "\n");
  console.log("recorded fixtures/llm-replay.json");
}
