/** @jsxImportSource @openrin/theme-sdk */
import { defineSsrPlugin } from "@openrin/plugin-kernel/ssr";
import { Text } from "@openrin/theme-sdk";

export default defineSsrPlugin({
  id: "ai-summary",
  inject: ["ssr"],
  apply(ctx) {
    const ssr = ctx.require("ssr");
    ctx.onDispose(
      ssr.addSlot(
        "entry:after-content",
        ({ mode, model }) => {
          if (mode !== "entry") return null;
          const m = model as { entry?: { aiSummary?: string | null } };
          if (!m.entry?.aiSummary) return null;
          return (
            <aside class="rin-ai-summary-box" data-rin-ai-summary="">
              <Text as="p" size="sm">
                {m.entry.aiSummary}
              </Text>
            </aside>
          );
        },
        { order: -10 },
      ),
    );
  },
});
