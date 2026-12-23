import type { FastD1Client } from "@openrin/blog-core/fast-reader";
import type { RinD1Database } from "@openrin/contracts/lite";
import { defineSsrPlugin } from "@openrin/plugin-kernel/ssr";
import { registerTableProvenance } from "@openrin/server/input-provenance";
import { MEDIA_RULES } from "./provenance.ts";
import {
  fetchMediaBlurHashesForUrls,
  fetchMediaMetadataForUrls,
  fetchMediaVariantsForUrls,
} from "./server/fast-reader.ts";

export default defineSsrPlugin({
  id: "media",
  inject: ["ssr"],
  apply(ctx) {
    const ssr = ctx.require("ssr");
    for (const rule of MEDIA_RULES) ctx.onDispose(registerTableProvenance(rule));
    ctx.provide("ssrMedia", {
      fetchVariants: (db: unknown, urls: Iterable<string | null | undefined>) =>
        fetchMediaVariantsForUrls(db as FastD1Client, urls),
      fetchBlurHashes: (db: unknown, urls: Iterable<string | null | undefined>) =>
        fetchMediaBlurHashesForUrls(db as FastD1Client, urls),
      fetchMediaMetadata: (db: unknown, urls: Iterable<string | null | undefined>) =>
        fetchMediaMetadataForUrls(db as FastD1Client, urls),
    });

    ctx.onDispose(
      ssr.extendPageBatch("entries", () => ({
        async afterBatch(db: RinD1Database, { mediaUrls }, state) {
          if (mediaUrls.length === 0) return;
          const { variantsByUrl, blurhashByUrl } = await fetchMediaMetadataForUrls(
            db as unknown as FastD1Client,
            mediaUrls,
          );
          state.variantsByUrl = variantsByUrl;
          state.blurhashByUrl = blurhashByUrl;
        },
      })),
    );

    ctx.onDispose(
      ssr.extendPageBatch("entry", () => ({
        async afterBatch(db: RinD1Database, { mediaUrls }, state) {
          if (mediaUrls.length === 0) return;
          const { variantsByUrl, blurhashByUrl } = await fetchMediaMetadataForUrls(
            db as unknown as FastD1Client,
            mediaUrls,
          );
          state.variantsByUrl = variantsByUrl;
          state.blurhashByUrl = blurhashByUrl;
        },
      })),
    );
  },
});
