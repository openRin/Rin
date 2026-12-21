import type {
  MediaChunkRewriteContributor,
  MediaCollectLiveRefsPayload,
  MediaLightRewriteContributor,
  MediaLiveRefContributor,
  MediaRefsChunkContributor,
  MediaRefsChunkHelpers,
  MediaRewriteUrlsHelpers,
  MediaRewriteUrlsPayload,
} from "@openrin/blog-core/events";
import type { RinD1Database } from "@openrin/contracts";
import type { PluginRuntimeContext } from "@openrin/plugin-kernel/server";
import { compactExcerpt, extractReferencedMediaKeys } from "./media-refs.ts";
import { flushStatements } from "./media-url-rewrite-job.ts";
import {
  rewriteJsonValueMediaUrls,
  rewriteMediaUrlsInText,
  rewriteSingleMediaUrl,
} from "./media-url-rewrite-utils.ts";

export type MediaEventEmitter = PluginRuntimeContext["emit"];

let activeEmitter: MediaEventEmitter | null = null;

export function setMediaEventEmitter(emitter: MediaEventEmitter | null): void {
  activeEmitter = emitter;
}

export function getMediaEventEmitter(): MediaEventEmitter | null {
  return activeEmitter;
}

export const MEDIA_REF_CHUNK_HELPERS: MediaRefsChunkHelpers = {
  extractReferencedMediaKeys,
  compactExcerpt,
};

export const MEDIA_REWRITE_HELPERS: MediaRewriteUrlsHelpers = {
  rewriteSingleMediaUrl,
  rewriteMediaUrlsInText,
  rewriteJsonValueMediaUrls,
  flushStatements: (db, stmts) =>
    flushStatements(db as unknown as D1Database, stmts as D1PreparedStatement[]),
};

export async function collectMediaRefContributors(
  rawDb: D1Database,
  emitOverride?: MediaEventEmitter | null,
): Promise<{
  liveContributors: MediaLiveRefContributor[];
  chunkContributors: MediaRefsChunkContributor[];
}> {
  const payload: MediaCollectLiveRefsPayload = {
    db: rawDb as unknown as RinD1Database,
    liveContributors: [],
    chunkContributors: [],
  };
  const emit = emitOverride ?? activeEmitter;
  if (emit) {
    await emit.serial("media:collect-live-refs", payload);
  } else {
    console.warn("[media] No event emitter active; plugin media:collect-live-refs hooks skipped.");
  }
  return {
    liveContributors: payload.liveContributors,
    chunkContributors: payload.chunkContributors,
  };
}

export async function collectMediaRewriteContributors(
  rawDb: D1Database,
  emitOverride?: MediaEventEmitter | null,
): Promise<{
  lightContributors: MediaLightRewriteContributor[];
  chunkContributors: MediaChunkRewriteContributor[];
}> {
  const payload: MediaRewriteUrlsPayload = {
    db: rawDb as unknown as RinD1Database,
    lightContributors: [],
    chunkContributors: [],
  };
  const emit = emitOverride ?? activeEmitter;
  if (emit) {
    await emit.serial("media:rewrite-urls", payload);
  } else {
    console.warn("[media] No event emitter active; plugin media:rewrite-urls hooks skipped.");
  }
  return {
    lightContributors: payload.lightContributors,
    chunkContributors: payload.chunkContributors,
  };
}
