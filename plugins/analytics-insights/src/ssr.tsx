import { defineSsrPlugin } from "@openrin/plugin-kernel/ssr";
import { raw, type ThemeSiteViewModel } from "@openrin/theme-sdk";

export const analyticsInsightsSsrPlugin = defineSsrPlugin({
  id: "analytics-insights",
  inject: ["ssr"],
  apply(ctx) {
    const ssr = ctx.require("ssr");
    ctx.onDispose(
      ssr.addSlot("head:extra", ({ mode, url, site }) => {
        const s = site as unknown as ThemeSiteViewModel;
        if (mode === "not_found" || (mode === "entry" && s.modules.analytics)) {
          return null;
        }
        const payload = JSON.stringify({ path: url.pathname }).replaceAll('"', "&quot;");
        return {
          needsEnhancer: true,
          node: raw(
            `<meta name="rin-beacon-url" content="/api/v1/analytics/visit" /><meta name="rin-beacon-payload" content="${payload}" />`,
          ),
        };
      }),
    );
  },
});

export default analyticsInsightsSsrPlugin;
