/** @jsxImportSource @openrin/theme-sdk */
import type { EntryStatsDTO } from "@openrin/contracts/lite";
import { estimateHllCount } from "@openrin/core/hll";
import { defineSsrPlugin } from "@openrin/plugin-kernel/ssr";
import type { ThemeSiteViewModel } from "@openrin/theme-sdk";

export default defineSsrPlugin({
  id: "analytics",
  inject: ["ssr"],
  apply(ctx) {
    const ssr = ctx.require("ssr");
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
            <span data-rin-visit-entry={m.entry.id} data-views-template={`· ${template}`}>
              · {s.t("entry.viewsLabel", { pv: m.stats.pv, uv: m.stats.uv })}
            </span>
          ),
        };
      }),
    );
  },
});
