import { defineConfig, devices } from "@playwright/test";

// E2E runs on its own ports so it never collides with `pnpm dev` (3333/5173).
const API_PORT = 3334;
const WEB_PORT = 5174;
const WEB_URL = `http://127.0.0.1:${WEB_PORT}`;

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
      // Test mode: fake embeddings and a deterministic offline Claude transport.
      command: "pnpm --filter @rpi/server start",
      url: `http://127.0.0.1:${API_PORT}/health`,
      env: { RPI_TEST_MODE: "1", RPI_PORT: String(API_PORT), RPI_CORS_ORIGINS: WEB_URL },
      reuseExistingServer: false,
    },
    {
      command: `pnpm --filter @rpi/web exec vite --host 127.0.0.1 --port ${WEB_PORT} --strictPort`,
      url: WEB_URL,
      env: { VITE_API_URL: `http://127.0.0.1:${API_PORT}` },
      reuseExistingServer: false,
    },
  ],
});
