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

export async function ensureEmbedStylesheets(urls: readonly string[]): Promise<void> {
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

const DROP_CONTENT_TAGS = new Set([
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "svg",
  "math",
  "template",
  "noscript",
  "form",
  "input",
  "button",
  "textarea",
  "select",
  "option",
  "link",
  "meta",
  "base",
]);

const ALLOWED_EMBED_TAGS = new Set([
  "div",
  "span",
  "p",
  "a",
  "img",
  "picture",
  "source",
  "figure",
  "figcaption",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "ul",
  "ol",
  "li",
  "dl",
  "dt",
  "dd",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
  "blockquote",
  "pre",
  "code",
  "strong",
  "em",
  "b",
  "i",
  "u",
  "s",
  "small",
  "sub",
  "sup",
  "mark",
  "time",
  "br",
  "hr",
  "article",
  "section",
  "header",
  "footer",
  "nav",
  "aside",
  "main",
  "details",
  "summary",
]);

const ALLOWED_EMBED_ATTRS = new Set([
  "class",
  "id",
  "title",
  "alt",
  "lang",
  "dir",
  "role",
  "href",
  "src",
  "srcset",
  "sizes",
  "width",
  "height",
  "loading",
  "decoding",
  "target",
  "rel",
  "datetime",
  "colspan",
  "rowspan",
  "scope",
  "open",
]);

const URL_ATTRS = new Set(["href", "src"]);

function isSafeEmbedUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("//")) return false;
  if (trimmed.startsWith("/") || trimmed.startsWith("#")) return true;
  const lower = trimmed.toLowerCase();
  if (lower.startsWith("http://") || lower.startsWith("https://")) {
    return true;
  }
  return false;
}

function isSafeSrcset(rawSrcset: string): boolean {
  const candidates = rawSrcset.split(",");
  if (candidates.length === 0) return false;
  for (const part of candidates) {
    const trimmed = part.trim();
    if (!trimmed) return false;
    const urlToken = trimmed.split(/\s+/)[0] ?? "";
    if (!isSafeEmbedUrl(urlToken)) return false;
  }
  return true;
}

function isAllowedEmbedAttr(name: string): boolean {
  if (name === "style" || name === "srcdoc" || name === "formaction" || name === "xlink:href") {
    return false;
  }
  if (name.startsWith("on")) return false;
  if (name.startsWith("aria-")) return true;
  if (name.startsWith("data-")) return !name.startsWith("data-on");
  return ALLOWED_EMBED_ATTRS.has(name);
}

interface SanitizableNodeLike {
  readonly nodeType: number;
  readonly tagName?: string;
  readonly attributes?: ArrayLike<{ readonly name: string; readonly value: string }>;
  readonly childNodes?: ArrayLike<SanitizableNodeLike>;
  readonly firstChild?: SanitizableNodeLike | null;
  readonly parentNode?: {
    insertBefore(newNode: unknown, refNode: unknown): unknown;
  } | null;
  removeAttribute?(name: string): void;
  remove?(): void;
}

function unwrapElement(el: SanitizableNodeLike): void {
  const parent = el.parentNode;
  if (!parent) {
    el.remove?.();
    return;
  }
  while (el.firstChild) {
    parent.insertBefore(el.firstChild, el);
  }
  el.remove?.();
}

export function sanitizeEmbedFragment(root: SanitizableNodeLike | ParentNode): void {
  const childNodes = Array.from(
    (root as SanitizableNodeLike).childNodes ?? [],
  ) as SanitizableNodeLike[];
  for (const node of childNodes) {
    if (node.nodeType !== 1 || !node.tagName) continue;
    const tag = node.tagName.toLowerCase();

    if (DROP_CONTENT_TAGS.has(tag)) {
      node.remove?.();
      continue;
    }

    sanitizeEmbedFragment(node);

    if (!ALLOWED_EMBED_TAGS.has(tag)) {
      unwrapElement(node);
      continue;
    }

    for (const attr of Array.from(node.attributes ?? [])) {
      const name = attr.name.toLowerCase();
      if (!isAllowedEmbedAttr(name)) {
        node.removeAttribute?.(attr.name);
        continue;
      }
      if (URL_ATTRS.has(name) && !isSafeEmbedUrl(attr.value)) {
        node.removeAttribute?.(attr.name);
        continue;
      }
      if (name === "srcset" && !isSafeSrcset(attr.value)) {
        node.removeAttribute?.(attr.name);
      }
    }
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
