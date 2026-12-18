import type { FastD1Client } from "@openrin/blog-core/fast-reader";
import type { RinD1Database } from "@openrin/contracts/lite";
import { defineSsrPlugin } from "@openrin/plugin-kernel/ssr";
import {
  buildMediaVariantsQueryStatements,
  fetchMediaVariantsForUrls,
  parseMediaVariantsLookup,
  type RawMediaVariantLookupRow,
} from "./server/fast-reader.ts";

export default defineSsrPlugin({
  id: "media",
  inject: ["ssr"],
  apply(ctx) {
    const ssr = ctx.require("ssr");
    ctx.provide("ssrMedia", {
      fetchVariants: (db: unknown, urls: Iterable<string | null | undefined>) =>
        fetchMediaVariantsForUrls(db as FastD1Client, urls),
    });

    ctx.onDispose(
      ssr.extendPageBatch("entries", ({ db, params }) => {
        const mediaUrls = params.mediaUrls as Iterable<string | null | undefined> | undefined;
        if (!mediaUrls) return null;
        const stmts = buildMediaVariantsQueryStatements(db as unknown as FastD1Client, mediaUrls);
        if (stmts.length === 0) return null;
        return {
          statements: stmts as never[],
          parse(results, state) {
            const rows: RawMediaVariantLookupRow[] = [];
            for (const res of results) {
              if (res?.results) {
                rows.push(...(res.results as unknown as RawMediaVariantLookupRow[]));
              }
            }
            state.variantsByUrl = parseMediaVariantsLookup(rows);
          },
        };
      }),
    );

    ctx.onDispose(
      ssr.extendPageBatch("entry", () => ({
        async afterBatch(db: RinD1Database, { mediaUrls }, state) {
          state.variantsByUrl = await fetchMediaVariantsForUrls(
            db as unknown as FastD1Client,
            mediaUrls,
          );
        },
      })),
    );
  },
});
