const MAX_FORMATTERS = 32;
const OPTS: Intl.DateTimeFormatOptions = {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
};
const NAIVE_RE = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/;
const formatters = new Map<string, Intl.DateTimeFormat>();
function getFormatter(timeZone: string): Intl.DateTimeFormat | null {
  const key = timeZone.trim() || "UTC";
  const cached = formatters.get(key);
  if (cached) return cached;
  let fmt: Intl.DateTimeFormat;
  try {
    fmt = new Intl.DateTimeFormat("en-CA", { ...OPTS, timeZone: key });
  } catch {
    return key === "UTC" ? null : getFormatter("UTC");
  }
  if (formatters.size >= MAX_FORMATTERS) {
    const oldest = formatters.keys().next().value;
    if (oldest !== undefined) formatters.delete(oldest);
  }
  formatters.set(key, fmt);
  return fmt;
}
function getParts(iso: string, timeZone: string): Record<string, string> | null {
  const t = iso.trim();
  const d = t ? new Date(NAIVE_RE.test(t) ? `${t.replace(" ", "T")}Z` : t) : null;
  const fmt = d && !Number.isNaN(d.getTime()) ? getFormatter(timeZone) : null;
  if (!d || !fmt) return null;
  const p: Record<string, string> = {};
  for (const part of fmt.formatToParts(d)) p[part.type] = part.value;
  if (!p.year || !p.month || !p.day || !p.hour || !p.minute || !p.second) return null;
  if (p.hour === "24") p.hour = "00";
  return p;
}
export function formatDateTimeInTz(
  iso: string | null | undefined,
  timeZone = "UTC",
  options?: { seconds?: boolean },
): string {
  if (!iso) return "";
  const p = getParts(iso, timeZone);
  if (!p) {
    const raw = iso.trim().replace("T", " ");
    return raw.slice(0, options?.seconds ? 19 : 16);
  }
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}${options?.seconds ? `:${p.second}` : ""}`;
}
export function formatDateInTz(iso: string | null | undefined, timeZone = "UTC"): string {
  if (!iso) return "";
  const p = getParts(iso, timeZone);
  return p ? `${p.year}-${p.month}-${p.day}` : iso.trim().slice(0, 10);
}
