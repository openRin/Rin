export function entryPublicHref(slug: string, entryType?: "post" | "page"): string {
  const encoded = encodeURIComponent(slug);
  return entryType === "page" ? `/${encoded}` : `/post/${encoded}`;
}

export function resolveBrowserTimeZone(tz?: string): string {
  const trimmed = tz?.trim();
  if (trimmed) return trimmed;
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}
