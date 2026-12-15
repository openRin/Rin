import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vite";

interface PluginStylesJson {
  themes?: Record<string, string>;
  modules?: Record<string, string>;
}

function readPluginStyleInputs(): Record<string, string> {
  try {
    const raw = readFileSync(
      resolve(import.meta.dirname, "src/generated/plugin-styles.json"),
      "utf8",
    );
    const parsed = JSON.parse(raw) as PluginStylesJson;
    const inputs: Record<string, string> = {};
    for (const [id, path] of Object.entries(parsed.themes ?? {})) {
      inputs[`theme-${id}`] = path;
    }
    for (const [id, path] of Object.entries(parsed.modules ?? {})) {
      inputs[`plugin-${id}`] = path;
    }
    return inputs;
  } catch {
    return {};
  }
}

export default defineConfig({
  plugins: [vue()],
  css: {
    preprocessorMaxWorkers: 0,
    preprocessorOptions: {
      less: {
        math: "parens-division",
      },
    },
  },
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
        main: "src/styles/main.less",
        "theme-classic": "src/styles/theme-classic.less",
        "theme-shiue": "src/styles/theme-shiue.less",
        ...readPluginStyleInputs(),
      },
    },
  },
});
