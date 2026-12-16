const DANGEROUS_CONTAINER_TAGS = [
  "script",
  "style",
  "object",
  "embed",
  "noscript",
  "template",
  "foreignobject",
  "textarea",
];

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

function sanitizeInlineStyle(rawStyle: string): string | null {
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

  return kept.length > 0 ? kept.join("; ") : null;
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
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

function sanitizeTagAttributes(tagName: string, rawAttrs: string): string {
  if (!rawAttrs.trim()) {
    return "";
  }

  const tagSpecific = TAG_ALLOWED_ATTRS[tagName];
  const attrRegex = /([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  const result: string[] = [];
  let hasExternalTargetBlank = false;
  let hasRel = false;

  for (const match of rawAttrs.matchAll(attrRegex)) {
    const rawName = match[1];
    if (!rawName) {
      continue;
    }
    const attrName = rawName.toLowerCase();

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

    const rawVal = match[2] ?? match[3] ?? match[4] ?? "";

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
      const safeStyle = sanitizeInlineStyle(rawVal);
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
    if (match[2] === undefined && match[3] === undefined && match[4] === undefined) {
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

const ALLOWED_IFRAME_HOSTS = new Set([
  "www.youtube.com",
  "youtube.com",
  "www.youtube-nocookie.com",
  "youtube-nocookie.com",
  "player.bilibili.com",
  "bilibili.com",
  "player.vimeo.com",
  "vimeo.com",
  "open.spotify.com",
  "music.163.com",
  "codepen.io",
  "codesandbox.io",
  "stackblitz.com",
  "gist.github.com",
]);

const IFRAME_ALLOWED_ATTRS = new Set([
  "src",
  "title",
  "width",
  "height",
  "allow",
  "allowfullscreen",
  "frameborder",
  "loading",
  "referrerpolicy",
  "sandbox",
  "class",
  "style",
]);

const SAFE_IFRAME_REFERRER_POLICIES = new Set([
  "strict-origin-when-cross-origin",
  "origin",
  "no-referrer-when-downgrade",
]);

function sanitizeIframeTag(rawAttrs: string): string {
  const attrRegex = /([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  const parsed = new Map<string, string | null>();
  for (const match of rawAttrs.matchAll(attrRegex)) {
    const rawName = match[1];
    if (!rawName) continue;
    const attrName = rawName.toLowerCase();
    if (attrName.startsWith("on") || attrName === "srcdoc" || !IFRAME_ALLOWED_ATTRS.has(attrName)) {
      continue;
    }
    const rawVal =
      match[2] === undefined && match[3] === undefined && match[4] === undefined
        ? null
        : (match[2] ?? match[3] ?? match[4] ?? "");
    parsed.set(attrName, rawVal);
  }

  const rawSrc = parsed.get("src")?.trim() ?? "";
  let srcUrl: URL;
  try {
    srcUrl = new URL(rawSrc);
  } catch {
    return "";
  }
  if (srcUrl.protocol !== "https:" || !ALLOWED_IFRAME_HOSTS.has(srcUrl.hostname.toLowerCase())) {
    return "";
  }

  const attrs: string[] = [`src="${escapeAttrValue(srcUrl.toString())}"`];
  for (const [name, val] of parsed) {
    if (name === "src" || name === "loading" || name === "referrerpolicy") continue;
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

  attrs.push('loading="lazy"');
  const rawRef = parsed.get("referrerpolicy")?.trim().toLowerCase() ?? "";
  const refPolicy = SAFE_IFRAME_REFERRER_POLICIES.has(rawRef)
    ? rawRef
    : "strict-origin-when-cross-origin";
  attrs.push(`referrerpolicy="${refPolicy}"`);

  return `<iframe ${attrs.join(" ")}></iframe>`;
}

/**
 * Pure zero-DOM HTML/SVG allowlist sanitizer safe for Cloudflare Workers.
 */
export function sanitizeRenderedHtml(html: string): string {
  if (!html) {
    return "";
  }

  let output = html.replace(/<!--[\s\S]*?-->/g, "");

  const preservedIframes: string[] = [];
  output = output.replace(
    /<iframe\b([^>]*)>[\s\S]*?<\/iframe\s*>|<iframe\b([^>]*)\/?>/gi,
    (_, pairedAttrs?: string, selfAttrs?: string) => {
      const sanitized = sanitizeIframeTag(pairedAttrs ?? selfAttrs ?? "");
      if (!sanitized) return "";
      const token = `__RIN_IFRAME_${preservedIframes.length}__`;
      preservedIframes.push(sanitized);
      return token;
    },
  );

  for (const tag of DANGEROUS_CONTAINER_TAGS) {
    const pairedRe = new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}\\s*>`, "gi");
    const openOnlyRe = new RegExp(`<${tag}\\b[^>]*\\/?>`, "gi");
    output = output.replace(pairedRe, "").replace(openOnlyRe, "");
  }

  output = output.replace(
    /<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)(\s+(?:[^>"'/]|\/(?!>)|"[^"]*"|'[^']*')*)?\s*(\/?)>/g,
    (_, closingSlash: string, rawTagName: string, rawAttrs = "", selfClosingSlash: string) => {
      const tagName = rawTagName.toLowerCase();
      if (!ALLOWED_TAGS.has(tagName)) {
        return "";
      }

      if (closingSlash === "/") {
        return VOID_TAGS.has(tagName) ? "" : `</${tagName}>`;
      }

      const attrs = sanitizeTagAttributes(tagName, rawAttrs);
      const closing = selfClosingSlash === "/" && !VOID_TAGS.has(tagName) ? " />" : ">";
      return `<${tagName}${attrs}${closing}`;
    },
  );

  if (preservedIframes.length > 0) {
    output = output.replace(/__RIN_IFRAME_(\d+)__/g, (_, idx: string) => {
      return preservedIframes[Number(idx)] ?? "";
    });
  }

  return output.trim();
}
