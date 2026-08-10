import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      "/api": `http://127.0.0.1:${process.env.EWS_GATEWAY_PORT ?? "4318"}`,
    },
  },
  preview: {
    proxy: {
      "/api": `http://127.0.0.1:${process.env.EWS_GATEWAY_PORT ?? "4318"}`,
    },
  },
  test: {
    environment: "jsdom",
    exclude: ["**/node_modules/**", "**/dist/**", "e2e/**"],
  },
});
