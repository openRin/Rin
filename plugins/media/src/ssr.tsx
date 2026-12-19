import type { FastD1Client } from "@openrin/blog-core/fast-reader";
import type { RinD1Database } from "@openrin/contracts/lite";
import { defineSsrPlugin } from "@openrin/plugin-kernel/ssr";
import { fetchMediaVariantsForUrls } from "./server/fast-reader.ts";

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
      ssr.extendPageBatch("entries", () => ({
        async afterBatch(db: RinD1Database, { mediaUrls }, state) {
          if (mediaUrls.length === 0) return;
          state.variantsByUrl = await fetchMediaVariantsForUrls(
            db as unknown as FastD1Client,
            mediaUrls,
          );
        },
      })),
    );

    ctx.onDispose(
      ssr.extendPageBatch("entry", () => ({
        async afterBatch(db: RinD1Database, { mediaUrls }, state) {
          if (mediaUrls.length === 0) return;
          state.variantsByUrl = await fetchMediaVariantsForUrls(
            db as unknown as FastD1Client,
            mediaUrls,
          );
        },
      })),
    );
  },
});
