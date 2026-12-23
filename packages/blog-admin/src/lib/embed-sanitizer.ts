const SVG_NS = "http://www.w3.org/2000/svg";

const DROP_CONTENT_TAGS = new Set([
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "math",
  "template",
  "noscript",
  "textarea",
  "select",
  "option",
  "link",
  "meta",
  "base",
  "foreignobject",
  "title",
  "desc",
  "animate",
  "animatetransform",
  "animatemotion",
  "set",
  "mpath",
  "image",
  "feimage",
  "use",
  "audio",
  "video",
  "applet",
]);

const ALLOWED_HTML_TAGS = new Set([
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
  "form",
  "label",
  "button",
  "input",
]);

const ALLOWED_SVG_TAGS = new Set([
  "svg",
  "g",
  "path",
  "circle",
  "rect",
  "ellipse",
  "line",
  "polyline",
  "polygon",
  "defs",
  "clippath",
  "lineargradient",
  "radialgradient",
  "stop",
]);

const GLOBAL_ALLOWED_ATTRS = new Set(["class", "id", "title", "lang", "dir", "role", "hidden"]);

const HTML_TAG_ALLOWED_ATTRS: Readonly<Record<string, ReadonlySet<string>>> = {
  a: new Set(["href", "target", "rel"]),
  img: new Set(["src", "srcset", "sizes", "alt", "width", "height", "loading", "decoding"]),
  source: new Set(["src", "srcset", "sizes", "type", "media"]),
  time: new Set(["datetime"]),
  th: new Set(["colspan", "rowspan", "scope"]),
  td: new Set(["colspan", "rowspan", "scope"]),
  details: new Set(["open"]),
  label: new Set(["for"]),
  button: new Set(["type", "disabled"]),
  input: new Set(["type", "checked", "disabled", "name", "value"]),
};

const SVG_ALLOWED_ATTRS = new Set([
  "xmlns",
  "viewbox",
  "preserveaspectratio",
  "width",
  "height",
  "focusable",
  "fill",
  "fill-rule",
  "fill-opacity",
  "clip-rule",
  "clip-path",
  "mask",
  "opacity",
  "color",
  "stroke",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-miterlimit",
  "stroke-dasharray",
  "stroke-dashoffset",
  "stroke-opacity",
  "d",
  "cx",
  "cy",
  "r",
  "rx",
  "ry",
  "x",
  "y",
  "x1",
  "y1",
  "x2",
  "y2",
  "points",
  "transform",
  "offset",
  "stop-color",
  "stop-opacity",
  "gradientunits",
  "fx",
  "fy",
]);

const SVG_PAINT_REF_ATTRS = new Set(["fill", "stroke", "clip-path", "mask"]);
const ALLOWED_INPUT_TYPES = new Set(["checkbox", "radio"]);
const ALLOWED_BUTTON_TYPES = new Set(["button", "submit", "reset"]);
const URL_ATTRS = new Set(["href", "src"]);

const DANGEROUS_CSS_RE =
  /(?:url\s*\(|expression\s*\(|@import\b|(?:javascript|vbscript|data)\s*:|-moz-binding\b|behavior\s*:)/i;
const DANGEROUS_SVG_PAINT_RE = /(?:javascript|vbscript|data)\s*:/i;
const LOCAL_FRAGMENT_URL_RE = /^url\(\s*['"]?#[a-zA-Z0-9_.:-]+['"]?\s*\)$/i;
const SAFE_INLINE_STYLE_PROP_RE =
  /^(?:--[a-z0-9_-]+|width|height|min-width|max-width|min-height|max-height|color|background-color|border-color|opacity|fill|stroke|stroke-width|display|visibility|aspect-ratio|object-fit|gap|flex|grid-template-columns|margin(?:-(?:top|right|bottom|left))?|padding(?:-(?:top|right|bottom|left))?|border-radius|text-align|font-weight|font-size|line-height)$/i;

function decodeCssEscapes(css: string): string {
  if (!css.includes("\\")) return css;
  return css
    .replace(/\\([0-9a-f]{1,6})\s?/gi, (_m, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
    })
    .replace(/\\([^\n\r\f])/g, "$1");
}

function isSafeEmbedUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("//")) return false;
  if (trimmed.startsWith("/") || trimmed.startsWith("#")) return true;
  const lower = trimmed.toLowerCase();
  return lower.startsWith("http://") || lower.startsWith("https://");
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

function isSafeSvgPaintValue(rawValue: string): boolean {
  const decoded = decodeCssEscapes(rawValue).trim();
  if (!decoded) return false;
  if (DANGEROUS_SVG_PAINT_RE.test(decoded)) return false;
  if (/url\s*\(/i.test(decoded)) {
    return LOCAL_FRAGMENT_URL_RE.test(decoded);
  }
  return true;
}

function sanitizeEmbedInlineStyle(rawStyle: string): string | null {
  const stripped = rawStyle.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, "");
  const decoded = decodeCssEscapes(stripped);
  if (DANGEROUS_CSS_RE.test(stripped) || DANGEROUS_CSS_RE.test(decoded)) {
    return null;
  }
  const kept: string[] = [];
  for (const decl of decoded.split(";")) {
    const colon = decl.indexOf(":");
    if (colon === -1) continue;
    const prop = decl.slice(0, colon).trim();
    const val = decl.slice(colon + 1).trim();
    if (!prop || !val || /[<>"{}\0]/.test(val)) continue;
    if (SAFE_INLINE_STYLE_PROP_RE.test(prop)) {
      kept.push(`${prop.toLowerCase()}: ${val}`);
    }
  }
  return kept.length > 0 ? kept.join("; ") : null;
}

function isGlobalSafeAttr(name: string): boolean {
  if (name.startsWith("on")) return false;
  if (name.startsWith("aria-")) return true;
  if (name.startsWith("data-")) return !name.startsWith("data-on");
  return GLOBAL_ALLOWED_ATTRS.has(name);
}

export interface SanitizableNodeLike {
  readonly nodeType: number;
  readonly tagName?: string;
  readonly attributes?: ArrayLike<{ readonly name: string; readonly value: string }>;
  readonly childNodes?: ArrayLike<SanitizableNodeLike>;
  readonly firstChild?: SanitizableNodeLike | null;
  readonly parentNode?: {
    insertBefore(newNode: unknown, refNode: unknown): unknown;
  } | null;
  getAttribute?(name: string): string | null;
  setAttribute?(name: string, value: string): void;
  removeAttribute?(name: string): void;
  remove?(): void;
}

function getAttrValue(node: SanitizableNodeLike, lowerName: string): string | null {
  const direct = node.getAttribute?.(lowerName);
  if (direct !== undefined && direct !== null) return direct;
  for (const attr of Array.from(node.attributes ?? [])) {
    if (attr.name.toLowerCase() === lowerName) return attr.value;
  }
  return null;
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

function sanitizeAttrs(node: SanitizableNodeLike, tag: string, inSvg: boolean): void {
  for (const attr of Array.from(node.attributes ?? [])) {
    const name = attr.name.toLowerCase();
    if (
      name === "srcdoc" ||
      name === "formaction" ||
      name === "xlink:href" ||
      name.startsWith("on")
    ) {
      node.removeAttribute?.(attr.name);
      continue;
    }

    if (name === "style") {
      const safeStyle = sanitizeEmbedInlineStyle(attr.value);
      if (safeStyle) {
        node.setAttribute?.("style", safeStyle);
      } else {
        node.removeAttribute?.(attr.name);
      }
      continue;
    }

    if (isGlobalSafeAttr(name)) continue;

    if (inSvg) {
      if (!SVG_ALLOWED_ATTRS.has(name)) {
        node.removeAttribute?.(attr.name);
        continue;
      }
      if (name === "xmlns" && attr.value.trim() !== SVG_NS) {
        node.removeAttribute?.(attr.name);
        continue;
      }
      if (SVG_PAINT_REF_ATTRS.has(name) && !isSafeSvgPaintValue(attr.value)) {
        node.removeAttribute?.(attr.name);
      }
      continue;
    }

    const tagAllowed = HTML_TAG_ALLOWED_ATTRS[tag];
    if (!tagAllowed?.has(name)) {
      node.removeAttribute?.(attr.name);
      continue;
    }
    if (tag === "button" && name === "type") {
      if (!ALLOWED_BUTTON_TYPES.has(attr.value.trim().toLowerCase())) {
        node.removeAttribute?.(attr.name);
      }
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

export function sanitizeEmbedFragment(root: SanitizableNodeLike | ParentNode, inSvg = false): void {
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

    if (tag === "input" && !inSvg) {
      const inputType = (getAttrValue(node, "type") ?? "").trim().toLowerCase();
      if (!ALLOWED_INPUT_TYPES.has(inputType)) {
        node.remove?.();
        continue;
      }
    }

    const isSvgRoot = tag === "svg";
    const nextInSvg = inSvg || isSvgRoot;
    sanitizeEmbedFragment(node, nextInSvg);

    const allowed = inSvg ? ALLOWED_SVG_TAGS.has(tag) : isSvgRoot || ALLOWED_HTML_TAGS.has(tag);
    if (!allowed) {
      unwrapElement(node);
      continue;
    }

    sanitizeAttrs(node, tag, nextInSvg);
  }
}
