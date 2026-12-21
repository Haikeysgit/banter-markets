import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// Dev: the API runs on :8787 and is proxied, so the app and API share one origin (cookies, passkeys).
export default defineConfig({
  plugins: [react()],
  server: {
    port: Number(process.env.WEB_PORT ?? 5173),
    strictPort: !!process.env.WEB_PORT,
    proxy: { "/api": { target: `http://localhost:${process.env.API_PORT ?? 8787}`, changeOrigin: false } },
  },
  build: { outDir: "dist", sourcemap: true },
  test: {
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    exclude: ["e2e/**", "node_modules/**"],
    environment: "jsdom",
    testTimeout: 30_000,
  },
});
