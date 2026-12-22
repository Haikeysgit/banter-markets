import { defineConfig } from "@playwright/test";

// Browser end-to-end tests against the real app with a fake chain (server/src/e2e). Uses the
// installed Chrome, so nothing is downloaded.
export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  // A shared CI machine can stall; a real failure fails twice.
  retries: process.env.CI ? 1 : 0,
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  use: { baseURL: "http://localhost:5174", channel: "chrome", headless: true, trace: "retain-on-failure" },
  webServer: [
    { command: "pnpm -F @banter/server e2e:server", url: "http://127.0.0.1:8797/api/health", reuseExistingServer: false, timeout: 120_000, env: { E2E_PORT: "8797", WEB_ORIGIN: "http://localhost:5174" } },
    { command: "pnpm exec vite --bypass-lock", url: "http://localhost:5174", reuseExistingServer: false, timeout: 120_000, env: { WEB_PORT: "5174", API_PORT: "8797" } },
  ],
});
