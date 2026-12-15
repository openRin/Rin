import tailwindcss from "@tailwindcss/vite";
import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [vue(), tailwindcss()],
  server: { cors: true, port: 5173, strictPort: true },
  build: {
    outDir: "dist/client",
    emptyOutDir: true,
    manifest: true,
    cssCodeSplit: true,
    rollupOptions: {
      input: {
        islands: "src/client/islands-boot.ts",
        enhancer: "src/client/enhancer.ts",
        main: "src/styles/main.css",
        "theme-classic": "src/styles/theme-classic.css",
        "theme-shiue": "src/styles/theme-shiue.css",
      },
    },
  },
});
