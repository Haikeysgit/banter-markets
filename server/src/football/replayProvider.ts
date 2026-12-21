// Serves recorded real responses (fixtures/replay, written by scripts/record-replay.ts) by URL.
// Providers run unchanged on top of it: tests, and the judges' "historical replay" mode, use real
// finished matches without touching the network.
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import type { FetchJson } from "./types.js";

export function replayFetch(dir = "fixtures/replay"): FetchJson {
  const root = resolve(dir);
  const indexFile = join(root, "index.json");
  const index: Record<string, string> = existsSync(indexFile) ? JSON.parse(readFileSync(indexFile, "utf8")) : {};
  const cache = new Map<string, unknown>();
  return async (url) => {
    const file = index[url];
    if (!file) return undefined;
    if (!cache.has(file)) cache.set(file, JSON.parse(readFileSync(join(root, file), "utf8")));
    return cache.get(file);
  };
}
