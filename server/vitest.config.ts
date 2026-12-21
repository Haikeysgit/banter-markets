import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Each test starts an in-memory Postgres (PGlite); a cold start can take ~5 s on a laptop.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
