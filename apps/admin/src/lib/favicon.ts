export function syncDocumentFavicon(siteFavicon?: string | null, bustCache = false): void {
  if (typeof document === "undefined") {
    return;
  }

  let href = siteFavicon?.trim() || "/favicon.png";
  if (bustCache) {
    const sep = href.includes("?") ? "&" : "?";
    href = `${href}${sep}v=${Date.now()}`;
  }

  let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!link) {
    link = document.createElement("link");
    link.rel = "icon";
    document.head.appendChild(link);
  }
  if (link.getAttribute("href") !== href) {
    link.setAttribute("href", href);
  }
}
