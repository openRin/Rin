import { sanitizeEmbedFragment } from "./embed-sanitizer.ts";

export { sanitizeEmbedFragment };

export interface EmbedPreviewRef {
  readonly type: string;
  readonly key: string;
}

export interface EmbedPreviewResponse {
  readonly items: Record<string, string | null>;
  readonly stylesheets?: readonly string[];
}

export type EmbedPreviewFetcher = (payload: {
  embeds: EmbedPreviewRef[];
  locale: string;
  entrySlug?: string;
}) => Promise<EmbedPreviewResponse>;

export interface UseEmbedPreviewOptions {
  fetcher?: EmbedPreviewFetcher;
  missingLabel?: () => string;
  errorLabel?: () => string;
  debounceMs?: number;
  loadStylesheets?: (urls: readonly string[]) => Promise<void>;
}

interface CacheEntry {
  readonly html: string | null;
  readonly expiresAt: number;
}

const MAX_CACHE_ENTRIES = 128;
const HIT_TTL_MS = 60_000;
const MISS_TTL_MS = 5_000;
const DEFAULT_DEBOUNCE_MS = 200;
const STYLESHEET_TIMEOUT_MS = 1_500;
const EMBED_SELECTOR = ".rin-embed[data-rin-embed][data-rin-embed-key]";

const previewCache = new Map<string, CacheEntry>();
const loadedStylesheets = new Set<string>();

function isDetached(el: Element): boolean {
  return el.isConnected === false;
}

function isSafeStylesheetUrl(url: string): boolean {
  return url.startsWith("/") || url.startsWith("http://localhost:");
}

function getCachedEmbed(cacheKey: string, now = Date.now()): CacheEntry | null {
  const entry = previewCache.get(cacheKey);
  if (!entry) return null;
  if (entry.expiresAt <= now) {
    previewCache.delete(cacheKey);
    return null;
  }
  // Refresh LRU order.
  previewCache.delete(cacheKey);
  previewCache.set(cacheKey, entry);
  return entry;
}

function setCachedEmbed(cacheKey: string, html: string | null, now = Date.now()): void {
  const ttl = html === null ? MISS_TTL_MS : HIT_TTL_MS;
  previewCache.delete(cacheKey);
  previewCache.set(cacheKey, { html, expiresAt: now + ttl });
  while (previewCache.size > MAX_CACHE_ENTRIES) {
    const oldest = previewCache.keys().next().value;
    if (oldest === undefined) break;
    previewCache.delete(oldest);
  }
}

export function clearEmbedPreviewCache(): void {
  previewCache.clear();
  loadedStylesheets.clear();
}

async function ensureEmbedStylesheets(urls: readonly string[]): Promise<void> {
  if (typeof document === "undefined" || urls.length === 0) return;
  const pending: Promise<void>[] = [];

  for (const rawUrl of urls) {
    const url = rawUrl.trim();
    if (!url || !isSafeStylesheetUrl(url) || loadedStylesheets.has(url)) continue;
    loadedStylesheets.add(url);

    const existing = Array.from(
      document.head.querySelectorAll<HTMLLinkElement>("link[data-rin-embed-css]"),
    ).some((link) => link.getAttribute("href") === url);
    if (existing) continue;

    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = url;
    link.dataset.rinEmbedCss = "1";

    pending.push(
      new Promise<void>((resolve) => {
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(done, STYLESHEET_TIMEOUT_MS);
        link.addEventListener("load", done, { once: true });
        link.addEventListener("error", done, { once: true });
        document.head.appendChild(link);
      }),
    );
  }

  if (pending.length > 0) {
    await Promise.all(pending);
  }
}

export function mountReadOnlyEmbed(
  el: HTMLElement,
  cacheKey: string,
  html: string | null,
  missingText: string,
): void {
  el.dataset.rinEmbedResolved = cacheKey;
  delete el.dataset.rinEmbedError;
  if (html === null) {
    el.dataset.rinEmbedState = "missing";
    el.dataset.rinEmbedMissing = missingText;
    el.replaceChildren();
    return;
  }

  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  sanitizeEmbedFragment(tpl.content);

  const shell = document.createElement("div");
  shell.className = "rin-embed-preview-shell";
  shell.setAttribute("inert", "");
  shell.setAttribute("aria-disabled", "true");
  shell.appendChild(tpl.content);

  delete el.dataset.rinEmbedMissing;
  el.dataset.rinEmbedState = "ready";
  el.replaceChildren(shell);
}

export function useEmbedPreview(options: UseEmbedPreviewOptions = {}) {
  const fetcher = options.fetcher;
  const getMissingLabel = options.missingLabel ?? (() => "Not found");
  const getErrorLabel = options.errorLabel ?? (() => "Failed to load embed preview");
  const debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  const loadCss = options.loadStylesheets ?? ensureEmbedStylesheets;

  let seq = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  function clearTimer(): void {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  }

  function hydrate(
    root: HTMLElement | null,
    context: {
      locale: string;
      entrySlug?: string;
      onLayoutChange?: () => void;
    },
  ): void {
    if (!root || !fetcher) return;
    const nodes = Array.from(root.querySelectorAll<HTMLElement>(EMBED_SELECTOR));
    if (nodes.length === 0) {
      clearTimer();
      seq += 1;
      return;
    }

    const locale = context.locale || "zh-CN";
    const missingLabel = getMissingLabel();
    let hydratedSync = false;
    const missingMap = new Map<string, EmbedPreviewRef>();

    for (const el of nodes) {
      const type = el.dataset.rinEmbed?.trim() ?? "";
      const key = el.dataset.rinEmbedKey?.trim() ?? "";
      if (!type || !key) continue;

      const embedId = `${type}:${key}`;
      const cacheKey = `${locale}|${embedId}`;
      if (el.dataset.rinEmbedResolved === cacheKey) continue;

      const cached = getCachedEmbed(cacheKey);
      if (cached) {
        mountReadOnlyEmbed(el, cacheKey, cached.html, missingLabel);
        hydratedSync = true;
      } else {
        if (!el.dataset.rinEmbedState) {
          el.dataset.rinEmbedState = "loading";
        }
        if (!missingMap.has(embedId)) {
          missingMap.set(embedId, { type, key });
        }
      }
    }

    if (hydratedSync) {
      context.onLayoutChange?.();
    }

    if (missingMap.size === 0) {
      clearTimer();
      return;
    }

    const refs = Array.from(missingMap.values());
    clearTimer();
    const requestSeq = ++seq;

    timer = setTimeout(() => {
      timer = null;
      void fetcher({
        embeds: refs,
        locale,
        ...(context.entrySlug ? { entrySlug: context.entrySlug } : {}),
      })
        .then(async (res) => {
          if (requestSeq !== seq || isDetached(root)) return;
          if (res.stylesheets && res.stylesheets.length > 0) {
            await loadCss(res.stylesheets);
          }
          if (requestSeq !== seq || isDetached(root)) return;

          const items = res.items ?? {};
          const now = Date.now();
          for (const ref of refs) {
            const embedId = `${ref.type}:${ref.key}`;
            const html = Object.hasOwn(items, embedId) ? (items[embedId] ?? null) : null;
            setCachedEmbed(`${locale}|${embedId}`, html, now);
          }

          let mountedAny = false;
          const label = getMissingLabel();
          for (const el of Array.from(root.querySelectorAll<HTMLElement>(EMBED_SELECTOR))) {
            const type = el.dataset.rinEmbed?.trim() ?? "";
            const key = el.dataset.rinEmbedKey?.trim() ?? "";
            if (!type || !key) continue;
            const cacheKey = `${locale}|${type}:${key}`;
            if (el.dataset.rinEmbedResolved === cacheKey) continue;
            const cached = getCachedEmbed(cacheKey, now);
            if (!cached) continue;
            mountReadOnlyEmbed(el, cacheKey, cached.html, label);
            mountedAny = true;
          }

          if (mountedAny) {
            context.onLayoutChange?.();
          }
        })
        .catch((err) => {
          if (requestSeq !== seq || isDetached(root)) return;
          console.warn("[embed-preview] Failed to fetch embed previews:", err);
          const errorText = getErrorLabel();
          const requestedIds = new Set(refs.map((ref) => `${ref.type}:${ref.key}`));
          let updatedAny = false;
          for (const el of Array.from(root.querySelectorAll<HTMLElement>(EMBED_SELECTOR))) {
            const type = el.dataset.rinEmbed?.trim() ?? "";
            const key = el.dataset.rinEmbedKey?.trim() ?? "";
            if (!type || !key) continue;
            if (!requestedIds.has(`${type}:${key}`)) continue;
            if (el.dataset.rinEmbedState !== "loading") continue;
            delete el.dataset.rinEmbedResolved;
            delete el.dataset.rinEmbedMissing;
            el.dataset.rinEmbedState = "error";
            el.dataset.rinEmbedError = errorText;
            updatedAny = true;
          }
          if (updatedAny) {
            context.onLayoutChange?.();
          }
        });
    }, debounceMs);
  }

  function dispose(): void {
    clearTimer();
    seq += 1;
  }

  return { hydrate, dispose };
}
