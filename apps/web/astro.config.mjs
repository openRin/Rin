import cloudflare from "@astrojs/cloudflare";
import vue from "@astrojs/vue";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "astro/config";

export default defineConfig({
  output: "server",
  session: false,
  adapter: cloudflare({
    imageService: "passthrough",
  }),
  integrations: [vue()],
  vite: {
    plugins: [tailwindcss()],
    ssr: {
      noExternal: [
        "@rin/ui",
        "@rin/theme-next",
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
