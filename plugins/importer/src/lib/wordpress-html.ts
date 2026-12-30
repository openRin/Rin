const SAFE_URL_RE = /^(?:https?:|mailto:|tel:|\/(?!\/)|\.\/|\.\.\/|#)/i;
const SAFE_IMG_SRC_RE =
  /^(?:https?:|\/(?!\/)|\.\/|\.\.\/|data:image\/(?:png|jpeg|jpg|gif|webp|avif);base64,)/i;

const INTERACTIVE_HTML_RE = /<script\b|\son[a-z]+\s*=/i;
const FULL_HTML_DOC_RE = /^\s*(?:<!doctype\s+html\b|<html\b)/i;

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

function decodeHtmlEntities(raw: string, opts?: { keepAngleBrackets?: boolean }): string {
  const keepAngles = Boolean(opts?.keepAngleBrackets);
  return raw.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (full, entity: string) => {
    if (entity.startsWith("#x") || entity.startsWith("#X")) {
      const code = Number.parseInt(entity.slice(2), 16);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return full;
      if (keepAngles && (code === 60 || code === 62)) return code === 60 ? "&lt;" : "&gt;";
      return String.fromCodePoint(code);
    }
    if (entity.startsWith("#")) {
      const code = Number.parseInt(entity.slice(1), 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return full;
      if (keepAngles && (code === 60 || code === 62)) return code === 60 ? "&lt;" : "&gt;";
      return String.fromCodePoint(code);
    }
    const lower = entity.toLowerCase();
    if (keepAngles && (lower === "lt" || lower === "gt")) {
      return `&${lower};`;
    }
    return NAMED_ENTITIES[lower] ?? full;
  });
}

function escapeSrcdocAttr(html: string): string {
  return html
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\r\n|\r|\n/g, "&#10;");
}

function buildSandboxedIframe(innerHtml: string): string {
  const trimmed = innerHtml.trim();
  const doc = FULL_HTML_DOC_RE.test(trimmed)
    ? trimmed
    : [
        "<!doctype html>",
        "<html>",
        '<head><meta charset="utf-8"><style>body{margin:0;padding:8px;box-sizing:border-box;font-family:system-ui,-apple-system,sans-serif;}</style></head>',
        `<body>${trimmed}</body>`,
        "</html>",
      ].join("");
  const escaped = escapeSrcdocAttr(doc);
  return `<iframe sandbox="allow-scripts allow-forms allow-popups allow-modals" loading="lazy" style="width:100%;height:520px;border:0;" srcdoc="${escaped}"></iframe>`;
}

function getAttr(attrString: string, name: string): string {
  const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>\`]+))`, "i");
  const match = attrString.match(re);
  return decodeHtmlEntities(match?.[1] ?? match?.[2] ?? match?.[3] ?? "").trim();
}

function makeFence(code: string, lang: string): string {
  let maxRun = 2;
  for (const m of code.matchAll(/`+/g)) {
    if (m[0].length > maxRun) maxRun = m[0].length;
  }
  const fence = "`".repeat(maxRun + 1);
  const body = code.replace(/^\r?\n/, "").replace(/\r?\n$/, "");
  return `${fence}${lang}\n${body}\n${fence}`;
}

function makeInlineCode(raw: string): string {
  const code = decodeHtmlEntities(raw.replace(/<[^>]+>/g, ""));
  let maxRun = 0;
  for (const m of code.matchAll(/`+/g)) {
    if (m[0].length > maxRun) maxRun = m[0].length;
  }
  const delim = "`".repeat(maxRun + 1);
  const padded = code.startsWith("`") || code.endsWith("`") ? ` ${code} ` : code;
  return `${delim}${padded}${delim}`;
}

function convertInlineFragment(html: string): string {
  let out = html;
  out = out.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_, inner: string) =>
    makeInlineCode(inner),
  );
  out = out.replace(/<img\b([^>]*)>/gi, (_, attrs: string) => {
    const src = getAttr(attrs, "src");
    if (!src || !SAFE_IMG_SRC_RE.test(src)) return "";
    const alt = getAttr(attrs, "alt").replace(/[[\]]/g, "\\$&");
    return `![${alt}](${src})`;
  });
  out = out.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (_, attrs: string, inner: string) => {
    const label = convertInlineFragment(inner).replace(/\s+/g, " ").trim();
    const href = getAttr(attrs, "href");
    if (!href || !SAFE_URL_RE.test(href)) return label;
    return `[${label || href}](${href})`;
  });
  out = out.replace(/<(?:strong|b)\b[^>]*>([\s\S]*?)<\/(?:strong|b)>/gi, (_, inner: string) => {
    const text = convertInlineFragment(inner).trim();
    return text ? `**${text}**` : "";
  });
  out = out.replace(/<(?:em|i)\b[^>]*>([\s\S]*?)<\/(?:em|i)>/gi, (_, inner: string) => {
    const text = convertInlineFragment(inner).trim();
    return text ? `*${text}*` : "";
  });
  out = out.replace(
    /<(?:del|s|strike)\b[^>]*>([\s\S]*?)<\/(?:del|s|strike)>/gi,
    (_, inner: string) => {
      const text = convertInlineFragment(inner).trim();
      return text ? `~~${text}~~` : "";
    },
  );
  out = out.replace(/<br\s*\/?>/gi, "  \n");
  out = out.replace(/<[^>]+>/g, "");
  return decodeHtmlEntities(out, { keepAngleBrackets: true });
}

function convertTable(tableHtml: string): string {
  const rows: string[][] = [];
  for (const rowMatch of tableHtml.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells: string[] = [];
    for (const cellMatch of rowMatch[1]!.matchAll(/<(?:th|td)\b[^>]*>([\s\S]*?)<\/(?:th|td)>/gi)) {
      const text = convertInlineFragment(cellMatch[1]!)
        .replace(/\r?\n+/g, " ")
        .replace(/\|/g, "\\|")
        .trim();
      cells.push(text);
    }
    if (cells.length > 0) rows.push(cells);
  }
  if (rows.length === 0) return "";
  const colCount = rows.reduce((max, r) => Math.max(max, r.length), 0);
  const pad = (r: string[]) => [...r, ...Array.from({ length: colCount - r.length }, () => "")];
  const header = `| ${pad(rows[0]!).join(" | ")} |`;
  const sep = `| ${Array.from({ length: colCount }, () => "---").join(" | ")} |`;
  const body = rows.slice(1).map((r) => `| ${pad(r).join(" | ")} |`);
  return `\n\n${[header, sep, ...body].join("\n")}\n\n`;
}

function convertList(listHtml: string, ordered: boolean, depth = 0): string {
  const lines: string[] = [];
  const indent = "  ".repeat(depth);
  let index = 1;
  // Walk top-level <li> elements inside this list while preserving nested lists.
  const liRe = /<li\b[^>]*>([\s\S]*?)<\/li>/gi;
  for (const m of listHtml.matchAll(liRe)) {
    let inner = m[1]!;
    const nested: string[] = [];
    inner = inner.replace(/<(ul|ol)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, tag: string, sub: string) => {
      nested.push(convertList(sub, tag.toLowerCase() === "ol", depth + 1));
      return "";
    });
    const text = convertInlineFragment(inner).replace(/\s+/g, " ").trim();
    const marker = ordered ? `${index}.` : "-";
    index += 1;
    if (text) lines.push(`${indent}${marker} ${text}`);
    for (const sub of nested) {
      if (sub.trim()) lines.push(sub.trimEnd());
    }
  }
  return depth === 0 ? `\n\n${lines.join("\n")}\n\n` : lines.join("\n");
}

function convertBlockquote(innerHtml: string): string {
  const md = convertInnerBlocks(innerHtml).trim();
  if (!md) return "";
  const quoted = md
    .split("\n")
    .map((line) => (line.trim() ? `> ${line}` : ">"))
    .join("\n");
  return `\n\n${quoted}\n\n`;
}

function convertInnerBlocks(html: string): string {
  let out = html;

  out = out.replace(/<table\b[^>]*>([\s\S]*?)<\/table>/gi, (m) => convertTable(m));

  out = out.replace(/<figure\b[^>]*>([\s\S]*?)<\/figure>/gi, (_, inner: string) => {
    const captionMatch = inner.match(/<figcaption\b[^>]*>([\s\S]*?)<\/figcaption>/i);
    const bodyWithoutCaption = inner.replace(/<figcaption\b[^>]*>[\s\S]*?<\/figcaption>/gi, "");
    const body = convertInlineFragment(bodyWithoutCaption).trim();
    const caption = captionMatch ? convertInlineFragment(captionMatch[1]!).trim() : "";
    if (!body && !caption) return "";
    return caption ? `\n\n${body}\n\n*${caption}*\n\n` : `\n\n${body}\n\n`;
  });

  out = out.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, level: string, inner: string) => {
    const text = convertInlineFragment(inner).replace(/\s+/g, " ").trim();
    if (!text) return "";
    return `\n\n${"#".repeat(Number(level))} ${text}\n\n`;
  });

  // Convert inner blockquotes first if simple, then outer ones.
  let prev = "";
  while (prev !== out) {
    prev = out;
    out = out.replace(
      /<blockquote\b[^>]*>((?:(?!<blockquote\b)[\s\S])*?)<\/blockquote>/gi,
      (_, inner: string) => convertBlockquote(inner),
    );
  }

  out = out.replace(
    /<(ul|ol)\b[^>]*>((?:(?!<(?:ul|ol)\b)[\s\S])*?)<\/\1>/gi,
    (_, tag: string, inner: string) => convertList(inner, tag.toLowerCase() === "ol", 0),
  );
  // Handle remaining outer lists containing nested lists.
  out = out.replace(/<(ul|ol)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, tag: string, inner: string) =>
    convertList(inner, tag.toLowerCase() === "ol", 0),
  );

  out = out.replace(/<hr\s*\/?>/gi, "\n\n---\n\n");
  out = out.replace(/<p\b[^>]*>([\s\S]*?)<\/p>/gi, (_, inner: string) => {
    const text = convertInlineFragment(inner).trim();
    return text ? `\n\n${text}\n\n` : "";
  });

  out = out.replace(/<\/(?:div|section|article|header|footer|main)>/gi, "\n\n");
  out = out.replace(/<(?:div|section|article|header|footer|main)\b[^>]*>/gi, "\n\n");
  out = convertInlineFragment(out);
  return out;
}

/**
 * Converts WordPress WXR HTML / Gutenberg block content into clean Markdown.
 * Interactive `<!-- wp:html -->` blocks containing scripts or event handlers are
 * wrapped in a single-line sandboxed `<iframe sandbox="allow-scripts allow-forms
 * allow-popups allow-modals" srcdoc="...">` (without `allow-same-origin`).
 * Stray `<script>` / `<style>` tags outside `wp:html` blocks are stripped.
 */
export function wordPressHtmlToMarkdown(rawHtml: string): string {
  if (!rawHtml?.trim()) return "";

  const placeholders: string[] = [];
  const stash = (value: string): string => {
    const idx = placeholders.length;
    placeholders.push(value);
    return `\n\n@@RIN_WP_BLOCK_${idx}@@\n\n`;
  };

  let working = rawHtml;

  // 1. Handle Gutenberg wp:html blocks before stripping comments/scripts/styles.
  working = working.replace(
    /<!--\s*wp:html(?:\s+[\s\S]*?)?-->([\s\S]*?)<!--\s*\/wp:html\s*-->/gi,
    (_, inner: string) => {
      if (INTERACTIVE_HTML_RE.test(inner)) {
        return stash(buildSandboxedIframe(inner));
      }
      return inner;
    },
  );

  // 2. Strip remaining Gutenberg comments and stray script/style/noscript blocks.
  working = working.replace(/<!--\s*\/?wp:[\s\S]*?-->/gi, "\n");
  working = working.replace(/<!--[\s\S]*?-->/g, "");
  working = working.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
  working = working.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "");
  working = working.replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, "");

  // 3. Stash <pre> / <pre><code> blocks as fenced Markdown code blocks.
  working = working.replace(
    /<pre\b([^>]*)>(?:\s*<code\b([^>]*)>([\s\S]*?)<\/code>\s*|([\s\S]*?))<\/pre>/gi,
    (_, preAttrs: string, codeAttrs = "", codeInner = "", rawPreInner = "") => {
      const classAttr = `${getAttr(codeAttrs, "class")} ${getAttr(preAttrs, "class")}`;
      const langMatch = classAttr.match(/\b(?:language|lang)-([a-zA-Z0-9_+-]+)\b/);
      const lang = langMatch?.[1] ?? "";
      const rawCode = codeAttrs || codeInner ? codeInner : rawPreInner;
      const decoded = decodeHtmlEntities(rawCode.replace(/<[^>]+>/g, ""));
      return stash(makeFence(decoded, lang));
    },
  );

  // 4. Stash inline <code> blocks before tag stripping so entities decode cleanly inside backticks.
  working = working.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_, inner: string) => {
    const idx = placeholders.length;
    placeholders.push(makeInlineCode(inner));
    return `@@RIN_WP_INLINE_${idx}@@`;
  });

  // 5. Convert block & inline HTML elements.
  let markdown = convertInnerBlocks(working);

  // 6. Restore stashed inline code and block placeholders.
  markdown = markdown.replace(/@@RIN_WP_INLINE_(\d+)@@/g, (_, idx: string) => {
    return placeholders[Number(idx)] ?? "";
  });
  markdown = markdown.replace(/@@RIN_WP_BLOCK_(\d+)@@/g, (_, idx: string) => {
    return placeholders[Number(idx)] ?? "";
  });

  return markdown
    .replace(/[ \t]+\n/g, (m) => (m.startsWith("  \n") ? "  \n" : "\n"))
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Converts WordPress WXR comment content (plain text or simple HTML) into clean
 * plain text for Rin's plain-text comment body renderer.
 */
export function wordPressCommentToPlainText(rawHtml: string): string {
  if (!rawHtml?.trim()) return "";
  let out = rawHtml
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, "");
  out = out.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (_, attrs: string, inner: string) => {
    const label = decodeHtmlEntities(inner.replace(/<\/?[a-zA-Z][^>]*>/g, "")).trim();
    const href = getAttr(attrs, "href");
    if (!href || !/^https?:/i.test(href)) return label;
    if (!label || label === href) return href;
    return `${label} (${href})`;
  });
  out = out
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|blockquote|pre|li|h[1-6])>/gi, "\n\n")
    .replace(/<\/?[a-zA-Z][^>]*>/g, "");
  return decodeHtmlEntities(out)
    .replace(/\r\n|\r/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
