import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vite";

const rawBase = process.env.RIN_ADMIN_BASE || "/admin/";
const base = rawBase.endsWith("/") ? rawBase : `${rawBase}/`;

export default defineConfig({
  base,
  plugins: [vue()],
  css: {
    preprocessorMaxWorkers: 0,
    preprocessorOptions: {
      less: {
        math: "parens-division",
      },
    },
  },
  server: {
    port: 4322,
    proxy: {
      "/api": {
        target: "http://localhost:4321",
        changeOrigin: true,
      },
    },
  },
});
