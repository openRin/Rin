import {
  ALLOWED_TAGS,
  DANGEROUS_CONTAINER_TAG_SET,
  decodeHtmlEntities,
  escapeAttrValue,
  GLOBAL_ALLOWED_ATTRS,
  IFRAME_ALLOWED_ATTRS,
  isSafeUri,
  SAFE_SRCDOC_SANDBOX_TOKENS,
  SVG_CAMELCASE_ATTRS,
  sanitizeIframeSrc,
  sanitizeInlineStyle,
  TAG_ALLOWED_ATTRS,
  VALID_IFRAME_LOADING,
  VALID_IFRAME_REFERRER_POLICIES,
  VOID_TAGS,
} from "./sanitize-rules.ts";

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
      if (attrName === "type") {
        if (rawVal.toLowerCase() !== "checkbox") {
          return ' type="checkbox" disabled';
        }
        result.push('type="checkbox"');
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
      const tokens = rawVal.split(/\s+/).filter(Boolean);
      if (!tokens.includes("noopener")) tokens.push("noopener");
      if (!tokens.includes("noreferrer")) tokens.push("noreferrer");
      result.push(`rel="${escapeAttrValue(tokens.join(" "))}"`);
      continue;
    }

    const emitName = SVG_CAMELCASE_ATTRS[attrName] ?? attrName;
    if (!hasVal) {
      result.push(emitName);
    } else {
      result.push(`${emitName}="${escapeAttrValue(rawVal)}"`);
    }
  }

  if (tagName === "input") {
    if (!result.includes('type="checkbox"')) result.unshift('type="checkbox"');
    if (!result.includes("disabled")) result.push("disabled");
  }

  if (tagName === "a" && hasExternalTargetBlank && !hasRel) {
    result.push('rel="noopener noreferrer"');
  }

  return result.length > 0 ? ` ${result.join(" ")}` : "";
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
    attrs.push(`src="${escapeAttrValue(safeSrc)}"`);
  }
  if (hasSrcdoc) {
    const decodedSrcdoc = decodeHtmlEntities(parsed.get("srcdoc") ?? "");
    attrs.push(`srcdoc="${escapeAttrValue(decodedSrcdoc, true)}"`);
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
