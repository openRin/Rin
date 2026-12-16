import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "vite";

interface PluginAssetsJson {
  themes?: Record<string, string>;
  modules?: Record<string, string>;
  islands?: Record<string, string>;
}

function readPluginStyleInputs(): Record<string, string> {
  try {
    const raw = readFileSync(
      resolve(import.meta.dirname, "src/generated/plugin-assets.json"),
      "utf8",
    );
    const parsed = JSON.parse(raw) as PluginAssetsJson;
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
        ...readPluginStyleInputs(),
      },
    },
  },
});
