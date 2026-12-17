export const DANGEROUS_CONTAINER_TAG_SET = new Set([
  "script",
  "style",
  "object",
  "embed",
  "noscript",
  "template",
  "foreignobject",
  "textarea",
]);

export const VOID_TAGS = new Set(["br", "hr", "img", "input", "col", "stop", "use", "source"]);

export const ALLOWED_TAGS = new Set([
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

export const GLOBAL_ALLOWED_ATTRS = new Set([
  "id",
  "class",
  "title",
  "dir",
  "lang",
  "role",
  "tabindex",
  "style",
]);

export const TAG_ALLOWED_ATTRS: Record<string, ReadonlySet<string>> = {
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

export const IFRAME_ALLOWED_ATTRS = new Set([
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

export const VALID_IFRAME_REFERRER_POLICIES = new Set([
  "no-referrer",
  "no-referrer-when-downgrade",
  "origin",
  "origin-when-cross-origin",
  "same-origin",
  "strict-origin",
  "strict-origin-when-cross-origin",
  "unsafe-url",
]);

export const VALID_IFRAME_LOADING = new Set(["lazy", "eager"]);

export const SAFE_SRCDOC_SANDBOX_TOKENS = new Set([
  "allow-scripts",
  "allow-forms",
  "allow-popups",
  "allow-modals",
  "allow-downloads",
  "allow-pointer-lock",
  "allow-presentation",
]);

export const SVG_CAMELCASE_ATTRS: Record<string, string> = {
  viewbox: "viewBox",
  preserveaspectratio: "preserveAspectRatio",
  gradientunits: "gradientUnits",
  markerwidth: "markerWidth",
  markerheight: "markerHeight",
  markerunits: "markerUnits",
  refx: "refX",
  refy: "refY",
};

const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|jpg|gif|webp|avif);base64,[a-z0-9+/=]+$/i;
const SAFE_CSS_PROP_RE =
  /^(?:--[a-z0-9_-]+|color|background-color|font-style|font-weight|font-size|line-height|text-decoration|text-align|width|height|min-width|max-width|min-height|max-height|margin(?:-(?:top|right|bottom|left))?|padding(?:-(?:top|right|bottom|left))?|border(?:-(?:top|right|bottom|left))?(?:-(?:width|style|color))?|display|position|top|right|bottom|left|vertical-align|opacity|fill|stroke|stroke-width|transform)$/i;

export function decodeHtmlEntities(value: string): string {
  if (value.indexOf("&") === -1) {
    return value;
  }
  return value
    .replace(/&#x([0-9a-f]+);?/gi, (full, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : full;
    })
    .replace(/&#([0-9]+);?/g, (full, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : full;
    })
    .replace(/&colon;/gi, ":")
    .replace(/&tab;/gi, "\t")
    .replace(/&newline;/gi, "\n")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

export function isSafeUri(rawValue: string, tagName: string, attrName: string): boolean {
  const decoded = decodeHtmlEntities(rawValue).trim();
  let compact = "";
  for (let i = 0; i < decoded.length; i += 1) {
    const code = decoded.charCodeAt(i);
    if (code > 32 && code !== 127) {
      compact += decoded[i];
    }
  }
  const lower = compact.toLowerCase();
  if (!lower) return false;
  if (tagName === "use") return lower.startsWith("#");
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
  if (colonIdx === -1) return true;
  const scheme = lower.slice(0, colonIdx);
  if (attrName === "src") {
    return scheme === "http" || scheme === "https";
  }
  return scheme === "http" || scheme === "https" || scheme === "mailto" || scheme === "tel";
}

export function sanitizeInlineStyle(
  rawStyle: string,
  styleCache?: Map<string, string | null>,
): string | null {
  if (styleCache) {
    const cached = styleCache.get(rawStyle);
    if (cached !== undefined) return cached;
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
    if (styleCache && styleCache.size < 512) styleCache.set(rawStyle, null);
    return null;
  }
  const kept: string[] = [];
  for (const decl of decoded.split(";")) {
    const colon = decl.indexOf(":");
    if (colon === -1) continue;
    const prop = decl.slice(0, colon).trim();
    const val = decl.slice(colon + 1).trim();
    if (!prop || !val) continue;
    if (SAFE_CSS_PROP_RE.test(prop) && !/[<>]/.test(val)) {
      kept.push(`${prop.toLowerCase()}: ${val}`);
    }
  }
  const result = kept.length > 0 ? kept.join("; ") : null;
  if (styleCache && styleCache.size < 512) styleCache.set(rawStyle, result);
  return result;
}

export function sanitizeIframeSrc(rawValue: string): string | null {
  const decoded = decodeHtmlEntities(rawValue).trim();
  if (!decoded) return null;
  let compact = "";
  for (let i = 0; i < decoded.length; i += 1) {
    const code = decoded.charCodeAt(i);
    if (code <= 31 || code === 127) return null;
    if (code > 32) compact += decoded[i];
  }
  if (!compact) return null;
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

export function escapeAttrValue(value: string, escapeGt = false): string {
  if (
    value.indexOf("&") === -1 &&
    value.indexOf('"') === -1 &&
    value.indexOf("<") === -1 &&
    (!escapeGt || value.indexOf(">") === -1)
  ) {
    return value;
  }
  let out = value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  if (escapeGt) out = out.replace(/>/g, "&gt;");
  return out;
}
