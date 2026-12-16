export const FAVICON_STORAGE_KEY = "rin-site-favicon";
export const EMPTY_FAVICON_HREF = "data:,";

export function inferFaviconMimeType(href: string): string | undefined {
  const clean = href.split(/[?#]/, 1)[0]?.toLowerCase() ?? "";
  if (clean.endsWith(".webp")) return "image/webp";
  if (clean.endsWith(".png")) return "image/png";
  if (clean.endsWith(".svg")) return "image/svg+xml";
  if (clean.endsWith(".ico")) return "image/x-icon";
  return undefined;
}

function ensureHeadLink(rel: string): HTMLLinkElement {
  let link = document.querySelector<HTMLLinkElement>(`link[rel="${rel}"]`);
  if (!link) {
    link = document.createElement("link");
    link.rel = rel;
    document.head.appendChild(link);
  }
  return link;
}

export function syncDocumentFavicon(siteFavicon?: string | null, bustCache = false): void {
  const trimmed = siteFavicon?.trim() ?? "";

  try {
    if (typeof localStorage !== "undefined") {
      if (trimmed) {
        localStorage.setItem(FAVICON_STORAGE_KEY, trimmed);
      } else {
        localStorage.removeItem(FAVICON_STORAGE_KEY);
      }
    }
  } catch {
    // Ignore storage quota/security errors
  }

  if (typeof document === "undefined") {
    return;
  }

  const iconLink = ensureHeadLink("icon");
  if (!trimmed) {
    if (iconLink.getAttribute("href") !== EMPTY_FAVICON_HREF) {
      iconLink.setAttribute("href", EMPTY_FAVICON_HREF);
    }
    iconLink.removeAttribute("type");
    document.querySelector<HTMLLinkElement>('link[rel="apple-touch-icon"]')?.remove();
    return;
  }

  let href = trimmed;
  if (bustCache) {
    const sep = href.includes("?") ? "&" : "?";
    href = `${href}${sep}v=${Date.now()}`;
  }

  if (iconLink.getAttribute("href") !== href) {
    iconLink.setAttribute("href", href);
  }
  const mimeType = inferFaviconMimeType(trimmed);
  if (mimeType) {
    iconLink.setAttribute("type", mimeType);
  } else {
    iconLink.removeAttribute("type");
  }

  const appleLink = ensureHeadLink("apple-touch-icon");
  if (appleLink.getAttribute("href") !== href) {
    appleLink.setAttribute("href", href);
  }
}
