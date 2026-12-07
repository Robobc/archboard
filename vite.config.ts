import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
// @ts-expect-error plain ESM module without types
import { archboardApi } from "./server/api.mjs";

// Loopback only: the API drives a local AWS Emulator and must not be reachable from other machines.
const HOST = process.env.ARCHBOARD_HOST ?? "127.0.0.1";

export default defineConfig({
  plugins: [react(), archboardApi()],
  server: { host: HOST, port: 5317, strictPort: true },
  preview: { host: HOST, port: 5318, strictPort: true },
});
