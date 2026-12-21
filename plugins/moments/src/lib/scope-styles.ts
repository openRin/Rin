const STYLE_BLOCK_RE = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;

/**
 * Verifies CSS brace balance while skipping comments, quoted strings, and escapes
 * so untrusted or malformed `}` cannot break out of an `@scope` wrapper.
 */
function hasBalancedCssBraces(css: string): boolean {
  let depth = 0;
  let i = 0;
  const len = css.length;
  while (i < len) {
    const ch = css[i]!;
    if (ch === "\\" && i + 1 < len) {
      i += 2;
      continue;
    }
    if (ch === "/" && css[i + 1] === "*") {
      const end = css.indexOf("*/", i + 2);
      if (end === -1) return false;
      i = end + 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      while (i < len) {
        const inner = css[i]!;
        if (inner === "\\" && i + 1 < len) {
          i += 2;
          continue;
        }
        if (inner === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth < 0) return false;
    }
    i += 1;
  }
  return depth === 0;
}

/**
 * Wraps `<style>` blocks inside a moment's rendered HTML in an `@scope` block
 * bound to `[data-rin-moment-scope="m-<id>"]` so styles never leak across moments.
 */
export function scopeMomentStyleBlocks(html: string, momentId: number): string {
  if (!html || !/<style\b/i.test(html)) return html;
  const scopeId = `m-${Math.trunc(momentId)}`;
  return html.replace(STYLE_BLOCK_RE, (_full, css: string) => {
    const trimmed = css.trim();
    if (!trimmed) return "";
    if (!hasBalancedCssBraces(trimmed)) return "";
    return `<style>@scope ([data-rin-moment-scope="${scopeId}"]) { ${trimmed} }</style>`;
  });
}
