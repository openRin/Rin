/** @jsxImportSource @openrin/jsx */
import type { EntryStatsDTO } from "@openrin/blog-core/contracts";
import { defineSsrPlugin } from "@openrin/plugin-kernel/ssr";
import { registerTableProvenance } from "@openrin/server/input-provenance";
import type { ThemeSiteViewModel } from "@openrin/theme-sdk";
import { registerAnalyticsPublicI18n } from "./i18n/public.ts";
import { estimateHllCount } from "./server/hll.ts";

registerAnalyticsPublicI18n();

export default defineSsrPlugin({
  id: "analytics",
  inject: ["ssr"],
  apply(ctx) {
    const ssr = ctx.require("ssr");
    ctx.onDispose(
      registerTableProvenance({ table: "entry_stats", ignore: true, privateFallback: true }),
    );
    ctx.onDispose(
      ssr.extendPageBatch("entry", ({ db, params }) => {
        const subQuery = params.subQuery as string | undefined;
        const bindArgs = params.bindArgs as unknown[] | undefined;
        if (!subQuery || !bindArgs) return null;
        return {
          statements: [
            db
              .prepare(
                `SELECT entry_id, pv, hll_data FROM entry_stats WHERE entry_id = ${subQuery} LIMIT 1`,
              )
              .bind(...bindArgs),
          ],
          parse(results, state) {
            const row = results[0]?.results?.[0] as
              | { entry_id: number; pv: number; hll_data: string }
              | undefined;
            if (row) {
              const stats: EntryStatsDTO = {
                entryId: row.entry_id,
                pv: Number(row.pv ?? 0),
                uv: estimateHllCount(row.hll_data ?? ""),
              };
              state.stats = stats;
            }
          },
        };
      }),
    );

    ctx.onDispose(
      ssr.addSlot("entry:meta", ({ mode, site, model }) => {
        if (mode !== "entry") return null;
        const s = site as unknown as ThemeSiteViewModel;
        const m = model as { entry: { id: number }; stats: EntryStatsDTO };
        const template = s.t("entry.viewsLabel", { pv: "__PV__", uv: "__UV__" });
        return {
          needsEnhancer: true,
          node: (
            <span
              data-rin-beacon-url="/api/v1/analytics/visit"
              data-rin-beacon-payload={JSON.stringify({ entryId: m.entry.id })}
              data-rin-beacon-template={`· ${template}`}
            >
              · {s.t("entry.viewsLabel", { pv: m.stats.pv, uv: m.stats.uv })}
            </span>
          ),
        };
      }),
    );
  },
});
