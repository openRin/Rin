import {
  ALLOWED_TAGS,
  DANGEROUS_CONTAINER_TAG_SET,
  decodeHtmlEntities,
  escapeAttrValue,
  GLOBAL_ALLOWED_ATTRS,
  IFRAME_ALLOWED_ATTRS,
  isSafeUri,
  SAFE_SRCDOC_SANDBOX_TOKENS,
  sanitizeIframeSrc,
  sanitizeInlineStyle,
  TAG_ALLOWED_ATTRS,
  VALID_IFRAME_LOADING,
  VALID_IFRAME_REFERRER_POLICIES,
} from "./sanitize-rules.ts";

interface RewriterElement {
  tagName: string;
  attributes: Iterable<[string, string]>;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): unknown;
  removeAttribute(name: string): unknown;
  remove(): unknown;
  removeAndKeepContent(): unknown;
  setInnerContent(content: string): unknown;
}

interface RewriterComment {
  remove(): unknown;
}

interface RewriterInstance {
  onDocument(handlers: { comments?(comment: RewriterComment): void }): RewriterInstance;
  on(selector: string, handlers: { element?(el: RewriterElement): void }): RewriterInstance;
  transform(response: Response): Response;
}

interface RewriterConstructor {
  new (): RewriterInstance;
}

const DANGEROUS_SELECTOR = Array.from(DANGEROUS_CONTAINER_TAG_SET).join(", ");

function handleIframeElement(el: RewriterElement, styleCache: Map<string, string | null>): void {
  const attrs = [...(el.attributes as unknown as Iterable<[string, string]>)];
  const parsed = new Map<string, string>();
  const rawNames = new Map<string, string>();

  for (const [rawName, rawVal] of attrs) {
    const attrName = rawName.toLowerCase();
    if (
      attrName.startsWith("on") ||
      (!IFRAME_ALLOWED_ATTRS.has(attrName) &&
        !attrName.startsWith("aria-") &&
        !attrName.startsWith("data-"))
    ) {
      el.removeAttribute(rawName);
      continue;
    }
    parsed.set(attrName, rawVal);
    rawNames.set(attrName, rawName);
  }

  const rawSrc = parsed.get("src");
  const safeSrc = typeof rawSrc === "string" ? sanitizeIframeSrc(rawSrc) : null;
  const hasSrcdoc = parsed.has("srcdoc");
  if (!safeSrc && !hasSrcdoc) {
    el.remove();
    return;
  }

  el.setInnerContent("");

  if (safeSrc) {
    if (rawSrc !== safeSrc) {
      el.setAttribute(rawNames.get("src") ?? "src", safeSrc);
    }
  } else if (parsed.has("src")) {
    el.removeAttribute(rawNames.get("src") ?? "src");
  }

  if (hasSrcdoc) {
    const decodedSrcdoc = decodeHtmlEntities(parsed.get("srcdoc") ?? "");
    el.setAttribute(rawNames.get("srcdoc") ?? "srcdoc", escapeAttrValue(decodedSrcdoc, true));
  }

  if (parsed.has("style")) {
    const rawStyle = parsed.get("style") ?? "";
    const safeStyle = rawStyle ? sanitizeInlineStyle(rawStyle, styleCache) : null;
    if (safeStyle) {
      if (safeStyle !== rawStyle) el.setAttribute(rawNames.get("style") ?? "style", safeStyle);
    } else {
      el.removeAttribute(rawNames.get("style") ?? "style");
    }
  }

  if (hasSrcdoc) {
    const rawSandbox = parsed.get("sandbox");
    if (rawSandbox !== undefined) {
      const kept = Array.from(
        new Set(
          rawSandbox
            .trim()
            .toLowerCase()
            .split(/\s+/)
            .filter((token) => SAFE_SRCDOC_SANDBOX_TOKENS.has(token)),
        ),
      );
      el.setAttribute(rawNames.get("sandbox") ?? "sandbox", kept.join(" "));
    } else {
      el.setAttribute("sandbox", "allow-scripts");
    }
  }

  const rawLoading = parsed.get("loading")?.trim().toLowerCase() ?? "";
  const loading = VALID_IFRAME_LOADING.has(rawLoading) ? rawLoading : "lazy";
  if (parsed.get("loading") !== loading) {
    el.setAttribute(rawNames.get("loading") ?? "loading", loading);
  }

  const rawRef = parsed.get("referrerpolicy")?.trim().toLowerCase() ?? "";
  if (VALID_IFRAME_REFERRER_POLICIES.has(rawRef)) {
    if (parsed.get("referrerpolicy") !== rawRef) {
      el.setAttribute(rawNames.get("referrerpolicy") ?? "referrerpolicy", rawRef);
    }
  } else if (safeSrc) {
    el.setAttribute(
      rawNames.get("referrerpolicy") ?? "referrerpolicy",
      "strict-origin-when-cross-origin",
    );
  } else if (parsed.has("referrerpolicy")) {
    el.removeAttribute(rawNames.get("referrerpolicy") ?? "referrerpolicy");
  }
}

function handleAllowedElement(el: RewriterElement, styleCache: Map<string, string | null>): void {
  const tagName = el.tagName.toLowerCase();
  if (tagName === "iframe" || DANGEROUS_CONTAINER_TAG_SET.has(tagName)) {
    return;
  }
  if (!ALLOWED_TAGS.has(tagName)) {
    el.removeAndKeepContent();
    return;
  }

  const attrs = [...(el.attributes as unknown as Iterable<[string, string]>)];
  if (tagName === "input") {
    let hasChecked = false;
    for (const [rawName] of attrs) {
      const name = rawName.toLowerCase();
      if (name === "checked") hasChecked = true;
      if (name !== "checked" && name !== "disabled") {
        el.removeAttribute(rawName);
      }
    }
    el.setAttribute("type", "checkbox");
    if (hasChecked) el.setAttribute("checked", "");
    el.setAttribute("disabled", "");
    return;
  }

  const tagSpecific = TAG_ALLOWED_ATTRS[tagName];
  let hasExternalTargetBlank = false;
  let hasRel = false;

  for (const [rawName, rawVal] of attrs) {
    const attrName = rawName.toLowerCase();
    if (attrName.startsWith("on") || attrName === "srcdoc" || attrName === "formaction") {
      el.removeAttribute(rawName);
      continue;
    }
    const isAllowed =
      GLOBAL_ALLOWED_ATTRS.has(attrName) ||
      Boolean(tagSpecific?.has(attrName)) ||
      attrName.startsWith("aria-") ||
      attrName.startsWith("data-");
    if (!isAllowed) {
      el.removeAttribute(rawName);
      continue;
    }

    if (
      attrName === "href" ||
      attrName === "src" ||
      attrName === "poster" ||
      attrName === "xlink:href"
    ) {
      if (!isSafeUri(rawVal, tagName, attrName)) {
        el.removeAttribute(rawName);
      }
      continue;
    }

    if (attrName === "style") {
      const safeStyle = sanitizeInlineStyle(rawVal, styleCache);
      if (!safeStyle) {
        el.removeAttribute(rawName);
      } else if (safeStyle !== rawVal) {
        el.setAttribute(rawName, safeStyle);
      }
      continue;
    }

    if (tagName === "a" && attrName === "target" && rawVal === "_blank") {
      hasExternalTargetBlank = true;
    } else if (tagName === "a" && attrName === "rel") {
      hasRel = true;
      const tokens = rawVal.split(/\s+/).filter(Boolean);
      let changed = false;
      if (!tokens.includes("noopener")) {
        tokens.push("noopener");
        changed = true;
      }
      if (!tokens.includes("noreferrer")) {
        tokens.push("noreferrer");
        changed = true;
      }
      if (changed) el.setAttribute(rawName, tokens.join(" "));
    }
  }

  if (tagName === "a" && hasExternalTargetBlank && !hasRel) {
    el.setAttribute("rel", "noopener noreferrer");
  }
}

/**
 * Native Rust-backed streaming HTML/SVG sanitizer using Cloudflare Workers `HTMLRewriter`.
 */
export async function sanitizeRenderedHtmlRewriter(html: string): Promise<string> {
  if (!html) {
    return "";
  }
  const styleCache = new Map<string, string | null>();
  const HTMLRewriterCtor = (globalThis as unknown as { HTMLRewriter: RewriterConstructor })
    .HTMLRewriter;
  const rewriter = new HTMLRewriterCtor()
    .onDocument({
      comments(c: RewriterComment) {
        c.remove();
      },
    })
    .on(DANGEROUS_SELECTOR, {
      element(el: RewriterElement) {
        el.remove();
      },
    })
    .on("iframe", {
      element(el: RewriterElement) {
        handleIframeElement(el, styleCache);
      },
    })
    .on("*", {
      element(el: RewriterElement) {
        handleAllowedElement(el, styleCache);
      },
    });

  const out = await rewriter.transform(new Response(html)).text();
  return out.trim();
}
