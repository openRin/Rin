const DANGEROUS_CONTAINER_TAG_SET = new Set([
  "script",
  "style",
  "object",
  "embed",
  "noscript",
  "template",
  "foreignobject",
  "textarea",
]);

const VOID_TAGS = new Set(["br", "hr", "img", "input", "col", "stop", "use", "source"]);

const ALLOWED_TAGS = new Set([
  // Document & prose
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "p",
  "br",
  "hr",
  "blockquote",
  "pre",
  "code",
  "span",
  "strong",
  "em",
  "b",
  "i",
  "u",
  "s",
  "del",
  "ins",
  "mark",
  "sub",
  "sup",
  "small",
  "kbd",
  "abbr",
  "a",
  "img",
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
  "caption",
  "colgroup",
  "col",
  "details",
  "summary",
  "figure",
  "figcaption",
  "div",
  "section",
  "input",
  "video",
  "audio",
  "source",
  // KaTeX / MathML
  "math",
  "semantics",
  "mrow",
  "mi",
  "mo",
  "mn",
  "msup",
  "msub",
  "msubsup",
  "mfrac",
  "msqrt",
  "mroot",
  "mtext",
  "mspace",
  "mtable",
  "mtr",
  "mtd",
  "annotation",
  // Safe SVG geometry (Mermaid / icons)
  "svg",
  "g",
  "path",
  "rect",
  "circle",
  "ellipse",
  "line",
  "polyline",
  "polygon",
  "text",
  "tspan",
  "defs",
  "marker",
  "lineargradient",
  "radialgradient",
  "stop",
  "clippath",
  "pattern",
  "use",
  "symbol",
]);

const GLOBAL_ALLOWED_ATTRS = new Set([
  "id",
  "class",
  "title",
  "dir",
  "lang",
  "role",
  "tabindex",
  "style",
]);

const TAG_ALLOWED_ATTRS: Record<string, ReadonlySet<string>> = {
  a: new Set(["href", "target", "rel"]),
  img: new Set(["src", "alt", "width", "height", "loading", "decoding"]),
  video: new Set([
    "src",
    "poster",
    "controls",
    "preload",
    "playsinline",
    "muted",
    "loop",
    "width",
    "height",
  ]),
  audio: new Set(["src", "controls", "preload", "muted", "loop"]),
  source: new Set(["src", "type"]),
  input: new Set(["type", "checked", "disabled"]),
  th: new Set(["colspan", "rowspan", "align"]),
  td: new Set(["colspan", "rowspan", "align"]),
  ol: new Set(["start", "type"]),
  details: new Set(["open"]),
  annotation: new Set(["encoding"]),
  math: new Set(["xmlns", "display"]),
  svg: new Set([
    "xmlns",
    "viewbox",
    "width",
    "height",
    "fill",
    "stroke",
    "stroke-width",
    "stroke-linecap",
    "stroke-linejoin",
    "preserveaspectratio",
  ]),
  g: new Set(["transform", "fill", "stroke", "stroke-width", "opacity", "clip-path"]),
  path: new Set([
    "d",
    "fill",
    "stroke",
    "stroke-width",
    "stroke-dasharray",
    "stroke-linecap",
    "stroke-linejoin",
    "marker-end",
    "marker-start",
    "transform",
    "opacity",
  ]),
  rect: new Set([
    "x",
    "y",
    "width",
    "height",
    "rx",
    "ry",
    "fill",
    "stroke",
    "stroke-width",
    "transform",
  ]),
  circle: new Set([
    "cx",
    "cy",
    "r",
    "fill",
    "stroke",
    "stroke-width",
    "stroke-linecap",
    "stroke-linejoin",
    "transform",
  ]),
  ellipse: new Set(["cx", "cy", "rx", "ry", "fill", "stroke", "stroke-width", "transform"]),
  line: new Set([
    "x1",
    "y1",
    "x2",
    "y2",
    "stroke",
    "stroke-width",
    "stroke-dasharray",
    "marker-end",
  ]),
  polyline: new Set(["points", "fill", "stroke", "stroke-width", "marker-end"]),
  polygon: new Set(["points", "fill", "stroke", "stroke-width", "transform"]),
  text: new Set([
    "x",
    "y",
    "dx",
    "dy",
    "text-anchor",
    "dominant-baseline",
    "fill",
    "font-size",
    "transform",
  ]),
  tspan: new Set(["x", "y", "dx", "dy", "fill"]),
  marker: new Set([
    "viewbox",
    "refx",
    "refy",
    "markerwidth",
    "markerheight",
    "orient",
    "markerunits",
  ]),
  lineargradient: new Set(["x1", "y1", "x2", "y2", "gradientunits"]),
  radialgradient: new Set(["cx", "cy", "r", "fx", "fy", "gradientunits"]),
  stop: new Set(["offset", "stop-color", "stop-opacity"]),
  use: new Set(["href", "xlink:href", "x", "y", "width", "height"]),
};

const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|jpg|gif|webp|avif);base64,[a-z0-9+/=]+$/i;
const SAFE_CSS_PROP_RE =
  /^(?:--[a-z0-9_-]+|color|background-color|font-style|font-weight|font-size|line-height|text-decoration|text-align|width|height|min-width|max-width|min-height|max-height|margin(?:-(?:top|right|bottom|left))?|padding(?:-(?:top|right|bottom|left))?|border(?:-(?:top|right|bottom|left))?(?:-(?:width|style|color))?|display|position|top|right|bottom|left|vertical-align|opacity|fill|stroke|stroke-width|transform)$/i;

function decodeHtmlEntities(value: string): string {
  if (value.indexOf("&") === -1) {
    return value;
  }
  return value
    .replace(/&#x([0-9a-f]+);?/gi, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replace(/&#([0-9]+);?/g, (_, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replace(/&colon;/gi, ":")
    .replace(/&tab;/gi, "\t")
    .replace(/&newline;/gi, "\n")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

function isSafeUri(rawValue: string, tagName: string, attrName: string): boolean {
  const decoded = decodeHtmlEntities(rawValue).trim();
  // Strip control characters and whitespace when checking protocol prefix
  let compact = "";
  for (let i = 0; i < decoded.length; i += 1) {
    const code = decoded.charCodeAt(i);
    if (code > 32 && code !== 127) {
      compact += decoded[i];
    }
  }
  const lower = compact.toLowerCase();

  if (!lower) {
    return false;
  }

  if (tagName === "use") {
    return lower.startsWith("#");
  }

  if (
    lower.startsWith("#") ||
    lower.startsWith("/") ||
    lower.startsWith("./") ||
    lower.startsWith("../")
  ) {
    return !lower.startsWith("//");
  }

  if (tagName === "img" && attrName === "src" && SAFE_DATA_IMAGE_RE.test(compact)) {
    return true;
  }

  const colonIdx = lower.indexOf(":");
  if (colonIdx === -1) {
    return true;
  }

  const scheme = lower.slice(0, colonIdx);
  if (attrName === "src") {
    return scheme === "http" || scheme === "https";
  }

  return scheme === "http" || scheme === "https" || scheme === "mailto" || scheme === "tel";
}

function sanitizeInlineStyle(
  rawStyle: string,
  styleCache?: Map<string, string | null>,
): string | null {
  if (styleCache) {
    const cached = styleCache.get(rawStyle);
    if (cached !== undefined) {
      return cached;
    }
  }
  const decoded = decodeHtmlEntities(rawStyle);
  const lower = decoded.toLowerCase();
  if (
    lower.includes("url(") ||
    lower.includes("expression(") ||
    lower.includes("@import") ||
    lower.includes("javascript:") ||
    lower.includes("vbscript:") ||
    lower.includes("-moz-binding") ||
    lower.includes("behavior")
  ) {
    if (styleCache && styleCache.size < 512) {
      styleCache.set(rawStyle, null);
    }
    return null;
  }

  const kept: string[] = [];
  for (const decl of decoded.split(";")) {
    const colon = decl.indexOf(":");
    if (colon === -1) {
      continue;
    }
    const prop = decl.slice(0, colon).trim();
    const val = decl.slice(colon + 1).trim();
    if (!prop || !val) {
      continue;
    }
    if (SAFE_CSS_PROP_RE.test(prop) && !/[<>]/.test(val)) {
      kept.push(`${prop.toLowerCase()}: ${val}`);
    }
  }

  const result = kept.length > 0 ? kept.join("; ") : null;
  if (styleCache && styleCache.size < 512) {
    styleCache.set(rawStyle, result);
  }
  return result;
}

const SVG_CAMELCASE_ATTRS: Record<string, string> = {
  viewbox: "viewBox",
  preserveaspectratio: "preserveAspectRatio",
  gradientunits: "gradientUnits",
  markerwidth: "markerWidth",
  markerheight: "markerHeight",
  markerunits: "markerUnits",
  refx: "refX",
  refy: "refY",
};

function escapeAttrValue(value: string): string {
  if (value.indexOf("&") === -1 && value.indexOf('"') === -1 && value.indexOf("<") === -1) {
    return value;
  }
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

function isAttrNameStart(code: number): boolean {
  return (
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) || // a-z
    code === 95 || // _
    code === 58 // :
  );
}

function isAttrNameChar(code: number): boolean {
  return (
    isAttrNameStart(code) ||
    (code >= 48 && code <= 57) || // 0-9
    code === 45 || // -
    code === 46 // .
  );
}

function sanitizeTagAttributes(
  tagName: string,
  rawAttrs: string,
  styleCache?: Map<string, string | null>,
): string {
  const len = rawAttrs.length;
  if (len === 0) {
    return "";
  }

  const tagSpecific = TAG_ALLOWED_ATTRS[tagName];
  const result: string[] = [];
  let hasExternalTargetBlank = false;
  let hasRel = false;
  let i = 0;

  while (i < len) {
    while (i < len && rawAttrs.charCodeAt(i) <= 32) {
      i += 1;
    }
    if (i >= len) {
      break;
    }

    if (!isAttrNameStart(rawAttrs.charCodeAt(i))) {
      i += 1;
      continue;
    }

    const nameStart = i;
    i += 1;
    while (i < len && isAttrNameChar(rawAttrs.charCodeAt(i))) {
      i += 1;
    }
    const attrName = rawAttrs.slice(nameStart, i).toLowerCase();

    while (i < len && rawAttrs.charCodeAt(i) <= 32) {
      i += 1;
    }

    let hasVal = false;
    let rawVal = "";
    if (i < len && rawAttrs.charCodeAt(i) === 61) {
      hasVal = true;
      i += 1;
      while (i < len && rawAttrs.charCodeAt(i) <= 32) {
        i += 1;
      }
      if (i < len) {
        const quote = rawAttrs.charCodeAt(i);
        if (quote === 34 || quote === 39) {
          i += 1;
          const valStart = i;
          const closeIdx = rawAttrs.indexOf(quote === 34 ? '"' : "'", i);
          if (closeIdx === -1) {
            rawVal = rawAttrs.slice(valStart);
            i = len;
          } else {
            rawVal = rawAttrs.slice(valStart, closeIdx);
            i = closeIdx + 1;
          }
        } else {
          const valStart = i;
          while (i < len) {
            const c = rawAttrs.charCodeAt(i);
            if (c <= 32 || c === 34 || c === 39 || c === 61 || c === 60 || c === 62 || c === 96) {
              break;
            }
            i += 1;
          }
          rawVal = rawAttrs.slice(valStart, i);
        }
      }
    }

    if (attrName.startsWith("on") || attrName === "srcdoc" || attrName === "formaction") {
      continue;
    }

    const isAllowed =
      GLOBAL_ALLOWED_ATTRS.has(attrName) ||
      Boolean(tagSpecific?.has(attrName)) ||
      attrName.startsWith("aria-") ||
      attrName.startsWith("data-");

    if (!isAllowed) {
      continue;
    }

    if (tagName === "input") {
      if (attrName === "type" && rawVal.toLowerCase() !== "checkbox") {
        continue;
      }
      if (attrName === "checked" || attrName === "disabled") {
        result.push(attrName);
        continue;
      }
    }

    if (
      attrName === "href" ||
      attrName === "src" ||
      attrName === "poster" ||
      attrName === "xlink:href"
    ) {
      if (!isSafeUri(rawVal, tagName, attrName)) {
        continue;
      }
    }

    if (attrName === "style") {
      const safeStyle = sanitizeInlineStyle(rawVal, styleCache);
      if (!safeStyle) {
        continue;
      }
      result.push(`style="${escapeAttrValue(safeStyle)}"`);
      continue;
    }

    if (tagName === "a" && attrName === "target" && rawVal === "_blank") {
      hasExternalTargetBlank = true;
    }
    if (tagName === "a" && attrName === "rel") {
      hasRel = true;
    }

    const emitName = SVG_CAMELCASE_ATTRS[attrName] ?? attrName;
    if (!hasVal) {
      result.push(emitName);
    } else {
      result.push(`${emitName}="${escapeAttrValue(rawVal)}"`);
    }
  }

  if (tagName === "a" && hasExternalTargetBlank && !hasRel) {
    result.push('rel="noopener noreferrer"');
  }

  return result.length > 0 ? ` ${result.join(" ")}` : "";
}

const IFRAME_ALLOWED_ATTRS = new Set([
  "src",
  "srcdoc",
  "title",
  "width",
  "height",
  "allow",
  "allowfullscreen",
  "frameborder",
  "scrolling",
  "loading",
  "referrerpolicy",
  "sandbox",
  "id",
  "name",
  "class",
  "style",
]);

const VALID_IFRAME_REFERRER_POLICIES = new Set([
  "no-referrer",
  "no-referrer-when-downgrade",
  "origin",
  "origin-when-cross-origin",
  "same-origin",
  "strict-origin",
  "strict-origin-when-cross-origin",
  "unsafe-url",
]);

const VALID_IFRAME_LOADING = new Set(["lazy", "eager"]);

const SAFE_SRCDOC_SANDBOX_TOKENS = new Set([
  "allow-scripts",
  "allow-forms",
  "allow-popups",
  "allow-modals",
  "allow-downloads",
  "allow-pointer-lock",
  "allow-presentation",
]);

function decodeAttrEntities(value: string): string {
  return value.replace(
    /&(#x[0-9a-f]+;?|#[0-9]+;?|lt;|gt;|quot;|apos;|amp;)/gi,
    (full, entity: string) => {
      const lower = entity.toLowerCase();
      if (lower === "lt;") return "<";
      if (lower === "gt;") return ">";
      if (lower === "quot;") return '"';
      if (lower === "apos;") return "'";
      if (lower === "amp;") return "&";
      if (lower.startsWith("#x")) {
        const code = Number.parseInt(lower.slice(2).replace(/;$/, ""), 16);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : full;
      }
      if (lower.startsWith("#")) {
        const code = Number.parseInt(lower.slice(1).replace(/;$/, ""), 10);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : full;
      }
      return full;
    },
  );
}

function escapeIframeAttrValue(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function sanitizeIframeSrc(rawValue: string): string | null {
  const decoded = decodeAttrEntities(rawValue).trim();
  if (!decoded) {
    return null;
  }

  let compact = "";
  for (let i = 0; i < decoded.length; i += 1) {
    const code = decoded.charCodeAt(i);
    if (code <= 31 || code === 127) {
      return null;
    }
    if (code > 32) {
      compact += decoded[i];
    }
  }
  if (!compact) {
    return null;
  }

  if (compact.startsWith("//")) {
    try {
      const url = new URL(`https:${decoded}`);
      return url.protocol === "https:" && url.hostname.length > 0 ? url.toString() : null;
    } catch {
      return null;
    }
  }

  if (compact.startsWith("/") || compact.startsWith("./") || compact.startsWith("../")) {
    return decoded;
  }

  try {
    const url = new URL(decoded);
    return (url.protocol === "https:" || url.protocol === "http:") && url.hostname.length > 0
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

function sanitizeIframeTag(rawAttrs: string): string {
  const attrRegex = /([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  const parsed = new Map<string, string | null>();
  for (const match of rawAttrs.matchAll(attrRegex)) {
    const rawName = match[1];
    if (!rawName) continue;
    const attrName = rawName.toLowerCase();
    if (attrName.startsWith("on")) {
      continue;
    }
    const isAllowed =
      IFRAME_ALLOWED_ATTRS.has(attrName) ||
      attrName.startsWith("aria-") ||
      attrName.startsWith("data-");
    if (!isAllowed) {
      continue;
    }
    const rawVal =
      match[2] === undefined && match[3] === undefined && match[4] === undefined
        ? null
        : (match[2] ?? match[3] ?? match[4] ?? "");
    parsed.set(attrName, rawVal);
  }

  const rawSrc = parsed.get("src");
  const safeSrc = typeof rawSrc === "string" ? sanitizeIframeSrc(rawSrc) : null;
  const hasSrcdoc = parsed.has("srcdoc");
  if (!safeSrc && !hasSrcdoc) {
    return "";
  }

  const attrs: string[] = [];
  if (safeSrc) {
    attrs.push(`src="${escapeIframeAttrValue(safeSrc)}"`);
  }
  if (hasSrcdoc) {
    const decodedSrcdoc = decodeAttrEntities(parsed.get("srcdoc") ?? "");
    attrs.push(`srcdoc="${escapeIframeAttrValue(decodedSrcdoc)}"`);
  }

  for (const [name, val] of parsed) {
    if (
      name === "src" ||
      name === "srcdoc" ||
      name === "sandbox" ||
      name === "loading" ||
      name === "referrerpolicy"
    ) {
      continue;
    }
    if (name === "style") {
      if (!val) continue;
      const safeStyle = sanitizeInlineStyle(val);
      if (safeStyle) attrs.push(`style="${escapeAttrValue(safeStyle)}"`);
      continue;
    }
    if (val === null) {
      attrs.push(name);
    } else {
      attrs.push(`${name}="${escapeAttrValue(val)}"`);
    }
  }

  if (hasSrcdoc) {
    if (parsed.has("sandbox")) {
      const rawSandbox = parsed.get("sandbox") ?? "";
      const keptTokens = Array.from(
        new Set(
          rawSandbox
            .trim()
            .toLowerCase()
            .split(/\s+/)
            .filter((token) => SAFE_SRCDOC_SANDBOX_TOKENS.has(token)),
        ),
      );
      attrs.push(`sandbox="${keptTokens.join(" ")}"`);
    } else {
      attrs.push('sandbox="allow-scripts"');
    }
  } else if (parsed.has("sandbox")) {
    const rawSandbox = parsed.get("sandbox");
    if (rawSandbox === null || rawSandbox === undefined) {
      attrs.push("sandbox");
    } else {
      attrs.push(`sandbox="${escapeAttrValue(rawSandbox)}"`);
    }
  }

  const rawLoading = parsed.get("loading")?.trim().toLowerCase() ?? "";
  const loading = VALID_IFRAME_LOADING.has(rawLoading) ? rawLoading : "lazy";
  attrs.push(`loading="${loading}"`);

  const rawRef = parsed.get("referrerpolicy")?.trim().toLowerCase() ?? "";
  if (VALID_IFRAME_REFERRER_POLICIES.has(rawRef)) {
    attrs.push(`referrerpolicy="${rawRef}"`);
  } else if (safeSrc) {
    attrs.push('referrerpolicy="strict-origin-when-cross-origin"');
  }

  return `<iframe ${attrs.join(" ")}></iframe>`;
}

function isTagNameStart(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isTagNameChar(code: number): boolean {
  return (
    isTagNameStart(code) ||
    (code >= 48 && code <= 57) || // 0-9
    code === 58 || // :
    code === 45 // -
  );
}

function findClosingTagEnd(html: string, fromIndex: number, tagName: string): number {
  const len = html.length;
  const tagLen = tagName.length;
  let searchFrom = fromIndex;

  while (searchFrom < len) {
    const closeStart = html.indexOf("</", searchFrom);
    if (closeStart === -1) {
      return -1;
    }
    const nameStart = closeStart + 2;
    if (
      nameStart + tagLen <= len &&
      html.slice(nameStart, nameStart + tagLen).toLowerCase() === tagName
    ) {
      let i = nameStart + tagLen;
      while (i < len && html.charCodeAt(i) <= 32) {
        i += 1;
      }
      if (i < len && html.charCodeAt(i) === 62) {
        return i + 1;
      }
    }
    searchFrom = closeStart + 2;
  }

  return -1;
}

/**
 * Pure zero-DOM HTML/SVG allowlist sanitizer safe for Cloudflare Workers.
 * Uses a single-pass O(n) linear scanner to avoid regex backtracking and
 * multi-pass allocation overhead on large Shiki/KaTeX/Mermaid documents.
 */
export function sanitizeRenderedHtml(html: string): string {
  if (!html) {
    return "";
  }

  const len = html.length;
  const out: string[] = [];
  const styleCache = new Map<string, string | null>();
  let pos = 0;

  while (pos < len) {
    const lt = html.indexOf("<", pos);
    if (lt === -1) {
      out.push(html.slice(pos));
      break;
    }

    if (lt > pos) {
      out.push(html.slice(pos, lt));
    }

    // HTML comment: <!-- ... -->
    if (html.startsWith("<!--", lt)) {
      const commentEnd = html.indexOf("-->", lt + 4);
      if (commentEnd === -1) {
        pos = len;
        break;
      }
      pos = commentEnd + 3;
      continue;
    }

    let idx = lt + 1;
    let isClosing = false;
    if (idx < len && html.charCodeAt(idx) === 47) {
      isClosing = true;
      idx += 1;
    }

    if (idx >= len || !isTagNameStart(html.charCodeAt(idx))) {
      out.push("<");
      pos = lt + 1;
      continue;
    }

    const nameStart = idx;
    idx += 1;
    while (idx < len && isTagNameChar(html.charCodeAt(idx))) {
      idx += 1;
    }
    const tagName = html.slice(nameStart, idx).toLowerCase();

    if (idx >= len) {
      out.push(html.slice(lt));
      break;
    }

    const afterName = html.charCodeAt(idx);
    if (afterName > 32 && afterName !== 62 && afterName !== 47) {
      out.push("<");
      pos = lt + 1;
      continue;
    }

    const attrStart = idx;
    let quote = 0;
    let gt = -1;
    for (let i = idx; i < len; i += 1) {
      const c = html.charCodeAt(i);
      if (quote !== 0) {
        if (c === quote) {
          quote = 0;
        }
      } else if (c === 34 || c === 39) {
        quote = c;
      } else if (c === 62) {
        gt = i;
        break;
      }
    }

    if (gt === -1) {
      out.push("<");
      pos = lt + 1;
      continue;
    }

    let attrEnd = gt;
    let selfClosing = false;
    if (attrEnd > attrStart && html.charCodeAt(attrEnd - 1) === 47) {
      selfClosing = true;
      attrEnd -= 1;
    }

    pos = gt + 1;

    if (DANGEROUS_CONTAINER_TAG_SET.has(tagName)) {
      if (!isClosing && !selfClosing) {
        const closeEnd = findClosingTagEnd(html, pos, tagName);
        if (closeEnd !== -1) {
          pos = closeEnd;
        }
      }
      continue;
    }

    if (tagName === "iframe") {
      if (isClosing) {
        continue;
      }
      const rawAttrs = html.slice(attrStart, attrEnd);
      if (!selfClosing) {
        const closeEnd = findClosingTagEnd(html, pos, "iframe");
        if (closeEnd !== -1) {
          pos = closeEnd;
        }
      }
      const sanitizedIframe = sanitizeIframeTag(rawAttrs);
      if (sanitizedIframe) {
        out.push(sanitizedIframe);
      }
      continue;
    }

    if (!ALLOWED_TAGS.has(tagName)) {
      continue;
    }

    if (isClosing) {
      if (!VOID_TAGS.has(tagName)) {
        out.push(`</${tagName}>`);
      }
      continue;
    }

    const rawAttrs = html.slice(attrStart, attrEnd);
    const attrs = sanitizeTagAttributes(tagName, rawAttrs, styleCache);
    const closing = selfClosing && !VOID_TAGS.has(tagName) ? " />" : ">";
    out.push(`<${tagName}${attrs}${closing}`);
  }

  return out.join("").trim();
}
