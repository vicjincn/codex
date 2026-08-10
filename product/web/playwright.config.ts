import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  use: {
    ...devices["Desktop Chrome"],
    baseURL: "http://127.0.0.1:15173",
    launchOptions: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE }
      : undefined,
  },
  webServer: [
    {
      command: "node e2e/mock-gateway.mjs",
      port: 14318,
      env: { EWS_GATEWAY_PORT: "14318" },
      reuseExistingServer: false,
    },
    {
      command: "pnpm exec vite --host 127.0.0.1 --port 15173",
      port: 15173,
      env: { EWS_GATEWAY_PORT: "14318" },
      reuseExistingServer: false,
    },
  ],
});
