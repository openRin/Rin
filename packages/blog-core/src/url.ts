function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/**
 * Sanitizes an external HTTP(S) URL, rejecting control characters and unsafe
 * schemes such as `javascript:`, `vbscript:`, and `data:`.
 */
export function sanitizeHttpUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || hasControlChar(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Sanitizes an avatar URL, permitting safe root-relative paths (`/...`,
 * excluding protocol-relative `//...`, backslashes, and control characters)
 * or valid `http:` / `https:` URLs.
 */
export function sanitizeAvatarUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || hasControlChar(trimmed)) return null;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    return trimmed.includes("\\") ? null : trimmed;
  }
  return sanitizeHttpUrl(trimmed);
}
