import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  use: {
    ...devices["Desktop Chrome"],
    baseURL: "http://127.0.0.1:5173",
    launchOptions: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE }
      : undefined,
  },
  webServer: [
    {
      command: "node e2e/mock-gateway.mjs",
      port: 4318,
      reuseExistingServer: false,
    },
    {
      command: "pnpm dev -- --port 5173",
      port: 5173,
      reuseExistingServer: false,
    },
  ],
});
