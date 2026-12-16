export const FAVICON_STORAGE_KEY = "rin-site-favicon";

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

  let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!trimmed) {
    link?.remove();
    return;
  }

  let href = trimmed;
  if (bustCache) {
    const sep = href.includes("?") ? "&" : "?";
    href = `${href}${sep}v=${Date.now()}`;
  }

  if (!link) {
    link = document.createElement("link");
    link.rel = "icon";
    document.head.appendChild(link);
  }
  if (link.getAttribute("href") !== href) {
    link.setAttribute("href", href);
  }
}
