import vue from "@vitejs/plugin-vue";
import { defineConfig, type Plugin } from "vite";

function cfasyncOptOut(): Plugin {
  return {
    name: "cfasync-opt-out",
    transformIndexHtml(html) {
      return html.replace(/<script(?![^>]*data-cfasync)/g, '<script data-cfasync="false"');
    },
  };
}

export default defineConfig({
  base: "/admin/",
  plugins: [vue(), cfasyncOptOut()],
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
