// Recorded LLM answers, so the accuracy test runs in CI without an API key. The file is
// written by running the accuracy test with a live key and AGENT_RECORD=1.
import { existsSync, readFileSync } from "node:fs";

import { LlmChain } from "../src/agent/llm.js";

const FILE = new URL("../../fixtures/llm-replay.json", import.meta.url);

type Recording = { provider: "groq" | "gemini"; model: string; answers: Record<string, string> };

export function replayingFetch() {
  const rec: Recording | undefined = existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : undefined;
  return {
    complete: (texts: string[]) => !!rec && texts.every((t) => t in rec.answers),
    chain: () => {
      if (!rec) throw new Error("no recording");
      const fetchFn = async (_url: string | URL | Request, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body));
        const user = rec.provider === "groq" ? body.messages.at(-1).content : body.contents.at(-1).parts[0].text;
        const content = rec.answers[JSON.parse(user).message];
        return rec.provider === "groq"
          ? new Response(JSON.stringify({ choices: [{ message: { content } }] }))
          : new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: content }] } }] }));
      };
      return new LlmChain([{ name: rec.provider, apiKey: "replay", model: rec.model }], fetchFn as typeof fetch);
    },
  };
}
