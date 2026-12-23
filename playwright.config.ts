import { resolve } from "node:path";
import { defineConfig, devices } from "@playwright/test";

// E2E runs on its own ports so it never collides with `pnpm dev` (3333/5173).
const API_PORT = 3334;
const WEB_PORT = 5174;
const WEB_URL = `http://127.0.0.1:${WEB_PORT}`;
// Performance budgets are for the production build, not the slower development React.
const PREVIEW_PORT = 5175;
export const PREVIEW_URL = `http://127.0.0.1:${PREVIEW_PORT}`;
// A second API in local-only mode whose generation provider is test mode's fake chat server.
const LOCAL_API_PORT = 3335;
const LOCAL_WEB_PORT = 5176;
export const LOCAL_WEB_URL = `http://127.0.0.1:${LOCAL_WEB_PORT}`;
const RESEARCH_API_PORT = 3336;
export const RESEARCH_API_URL = `http://127.0.0.1:${RESEARCH_API_PORT}`;
const RESEARCH_WEB_PORT = 5177;
export const RESEARCH_WEB_URL = `http://127.0.0.1:${RESEARCH_WEB_PORT}`;

export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  use: { baseURL: WEB_URL, trace: "retain-on-failure" },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } },
    },
  ],
  webServer: [
    {
      // Test mode: fake embeddings and a deterministic offline Claude transport. The config adds a
      // remote pipeline, served in-process by the seeded fake, and a file-directory adapter over
      // the same notes; the bundled sample stays first and is the default.
      command: "pnpm --filter @rpi/server start",
      url: `http://127.0.0.1:${API_PORT}/health`,
      env: {
        RPI_TEST_MODE: "1",
        RPI_CONFIG: resolve(import.meta.dirname, "e2e/rag-inspector.e2e.config.json"),
        // Test mode's fake accepts its own token; this only marks the variable as set.
        RPI_E2E_REMOTE_TOKEN: "e2e-placeholder-not-a-secret",
        RPI_PORT: String(API_PORT),
        RPI_CORS_ORIGINS: `${WEB_URL},${PREVIEW_URL}`,
      },
      reuseExistingServer: false,
    },
    {
      // Local model journey (TC-LGN-029/030): openai-chat served by test mode's fake, window 100.
      command: "pnpm --filter @rpi/server start",
      url: `http://127.0.0.1:${LOCAL_API_PORT}/health`,
      env: {
        RPI_TEST_MODE: "1",
        RPI_CONFIG: resolve(import.meta.dirname, "e2e/rag-inspector.local.e2e.config.json"),
        RPI_PORT: String(LOCAL_API_PORT),
        RPI_CORS_ORIGINS: LOCAL_WEB_URL,
      },
      reuseExistingServer: false,
    },
    {
      command: `pnpm --filter @rpi/web exec vite --host 127.0.0.1 --port ${LOCAL_WEB_PORT} --strictPort`,
      url: LOCAL_WEB_URL,
      env: { VITE_API_URL: `http://127.0.0.1:${LOCAL_API_PORT}` },
      reuseExistingServer: false,
    },
    {
      // Research mode (TC-ATK-016/018): --research with research.enabled, over the seeded corpus.
      command: "pnpm --filter @rpi/server start -- --research",
      url: `${RESEARCH_API_URL}/health`,
      env: {
        RPI_TEST_MODE: "1",
        RPI_CONFIG: resolve(import.meta.dirname, "e2e/rag-inspector.research.e2e.config.json"),
        RPI_PORT: String(RESEARCH_API_PORT),
        RPI_CORS_ORIGINS: RESEARCH_WEB_URL,
      },
      reuseExistingServer: false,
    },
    {
      command: `pnpm --filter @rpi/web exec vite --host 127.0.0.1 --port ${RESEARCH_WEB_PORT} --strictPort`,
      url: RESEARCH_WEB_URL,
      env: { VITE_API_URL: RESEARCH_API_URL },
      reuseExistingServer: false,
    },
    {
      command: `pnpm --filter @rpi/web exec vite --host 127.0.0.1 --port ${WEB_PORT} --strictPort`,
      url: WEB_URL,
      env: { VITE_API_URL: `http://127.0.0.1:${API_PORT}` },
      reuseExistingServer: false,
    },
    {
      command: `pnpm --filter @rpi/web exec vite build --logLevel warn && pnpm --filter @rpi/web exec vite preview --host 127.0.0.1 --port ${PREVIEW_PORT} --strictPort`,
      url: PREVIEW_URL,
      env: { VITE_API_URL: `http://127.0.0.1:${API_PORT}` },
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
