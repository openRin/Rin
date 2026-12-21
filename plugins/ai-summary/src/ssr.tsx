/** @jsxImportSource @openrin/jsx */
import { defineSsrPlugin } from "@openrin/plugin-kernel/ssr";
import type { ThemeSiteViewModel } from "@openrin/theme-sdk";
import { Icon, Row } from "@openrin/ui/ssr";
import { Sparkles } from "lucide";

export const aiSummarySsrPlugin = defineSsrPlugin({
  id: "ai-summary",
  inject: ["ssr"],
  apply(ctx) {
    const ssr = ctx.require("ssr");
    ctx.onDispose(
      ssr.addSlot("entry:before-content", ({ mode, site, model }) => {
        if (mode !== "entry") return null;
        const s = site as unknown as ThemeSiteViewModel;
        const entry = (model as { entry?: { aiSummary?: string | null; isProtected?: boolean } })
          ?.entry;
        if (!entry) return null;

        const title = s.t("entry.aiSummaryTitle");
        if (entry.aiSummary) {
          return {
            node: (
              <aside class="rin-ai-summary">
                <Row gap={2} align="center" class="rin-ai-summary-head">
                  <Icon icon={Sparkles} size={15} class="rin-ai-summary-icon" />
                  <span class="rin-ai-summary-title">{title}</span>
                </Row>
                <p class="rin-ai-summary-body" data-rin-ai-summary-body="">
                  {entry.aiSummary}
                </p>
              </aside>
            ),
          };
        }
        if (entry.isProtected) {
          return {
            node: (
              <aside class="rin-ai-summary" data-rin-ai-summary="" hidden>
                <Row gap={2} align="center" class="rin-ai-summary-head">
                  <Icon icon={Sparkles} size={15} class="rin-ai-summary-icon" />
                  <span class="rin-ai-summary-title">{title}</span>
                </Row>
                <p class="rin-ai-summary-body" data-rin-ai-summary-body="" />
              </aside>
            ),
          };
        }
        return null;
      }),
    );
  },
});

export default aiSummarySsrPlugin;
