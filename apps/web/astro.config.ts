import { resolve } from "node:path";
import cloudflare from "@astrojs/cloudflare";
import vue from "@astrojs/vue";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "astro/config";

const lazyVueServerRendererPath = resolve("./src/lib/lazy-vue-server-renderer.ts");

function rinLazyVueSsrPlugin() {
  return {
    name: "rin-lazy-vue-ssr",
    enforce: "pre" as const,
    applyToEnvironment(environment: { name: string }) {
      return environment.name === "ssr";
    },
    resolveId(id: string) {
      if (id === "@astrojs/vue/server.js" || id.endsWith("/@astrojs/vue/dist/server.js")) {
        return lazyVueServerRendererPath;
      }
      return null;
    },
  };
}

export default defineConfig({
  output: "server",
  session: false,
  adapter: cloudflare({
    imageService: "passthrough",
  }),
  integrations: [vue()],
  vite: {
    plugins: [tailwindcss(), rinLazyVueSsrPlugin()],
    ssr: {
      noExternal: [
        "@rin/ui",
        "@rin/theme-classic",
        "@rin/theme-shiue",
        "@rin/theme-sdk",
        "@rin/core",
        "@rin/server",
        "@rin/i18n",
        "@rin/contracts",
        "@rin/db",
        "@rin/markdown",
      ],
    },
  },
});
