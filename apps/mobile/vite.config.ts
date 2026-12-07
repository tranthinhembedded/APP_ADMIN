import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  base: "/m/",
  plugins: [react()],
  server: {
    port: 1421,
    strictPort: true,
    proxy: {
      "/api": "http://127.0.0.1:47800",
      "/ws": { target: "ws://127.0.0.1:47800", ws: true },
    },
  },
  build: {
    target: "es2022",
    outDir: "dist",
    emptyOutDir: true,
  },
});
