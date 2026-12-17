function inferFaviconMimeType(href: string): string | undefined {
  const clean = href.split(/[?#]/, 1)[0]?.toLowerCase() ?? "";
  if (clean.endsWith(".webp")) return "image/webp";
  if (clean.endsWith(".png")) return "image/png";
  if (clean.endsWith(".svg")) return "image/svg+xml";
  if (clean.endsWith(".ico")) return "image/x-icon";
  return undefined;
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

const EMPTY_ICON_LINK_RE = /<link\s+rel=["']icon["']\s+href=["']data:,["']\s*\/?>/i;

export function injectFaviconIntoAdminHtml(html: string, siteFavicon: string): string {
  const trimmed = siteFavicon.trim();
  if (!trimmed || !EMPTY_ICON_LINK_RE.test(html)) {
    return html;
  }
  const safeHref = escapeHtmlAttr(trimmed);
  const mime = inferFaviconMimeType(trimmed);
  const typeAttr = mime ? ` type="${mime}"` : "";
  return html.replace(
    EMPTY_ICON_LINK_RE,
    `<link rel="icon" href="${safeHref}"${typeAttr} />\n    <link rel="apple-touch-icon" href="${safeHref}" />`,
  );
}
