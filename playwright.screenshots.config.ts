import { defineConfig } from "@playwright/test";
import base from "./playwright.config";

// Documentation screenshots: the end-to-end servers in test mode (offline, deterministic, no
// keys), but its own spec outside e2e/ so `pnpm test:e2e` never writes images.
export default defineConfig({
  ...base,
  testDir: "scripts/screenshots",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: "list",
});
