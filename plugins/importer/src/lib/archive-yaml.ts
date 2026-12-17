const SAFE_YAML_PLAIN_RE = /^[A-Za-z0-9_./+@-][A-Za-z0-9_./+@-]*$/;
const MD_IMAGE_REF_RE = /(!\[[^\]]*\]\()([^)\s]+)((?:\s+"[^"]*")?\))/g;
const HTML_IMG_SRC_RE = /(<img\b[^>]*\bsrc=)(["'])([^"']+)\2/gi;

function formatYamlScalar(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "boolean" || typeof value === "number") return String(value);
  const str = String(value);
  if (str.length === 0) return '""';
  if (
    SAFE_YAML_PLAIN_RE.test(str) &&
    str !== "true" &&
    str !== "false" &&
    str !== "null" &&
    str !== "~" &&
    !Number.isFinite(Number(str))
  ) {
    return str;
  }
  return JSON.stringify(str);
}

export function serializeFrontmatter(fields: Record<string, unknown>, body: string): string {
  const lines: string[] = ["---"];
  for (const [key, val] of Object.entries(fields)) {
    if (val === undefined) continue;
    if (Array.isArray(val)) {
      if (val.length === 0) {
        lines.push(`${key}: []`);
      } else {
        lines.push(`${key}:`);
        for (const item of val) {
          lines.push(`  - ${formatYamlScalar(item)}`);
        }
      }
      continue;
    }
    lines.push(`${key}: ${formatYamlScalar(val)}`);
  }
  lines.push("---", "");
  const cleanBody = body.replace(/^\r?\n+/, "");
  return cleanBody ? `${lines.join("\n")}\n${cleanBody}\n` : `${lines.join("\n")}`;
}

function parseYamlScalar(raw: string): unknown {
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed === "null" || trimmed === "~") return null;
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) return Number(trimmed);
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    const inner = trimmed.slice(1, -1).trim();
    if (!inner) return [];
    return inner.split(",").map((part) => parseYamlScalar(part));
  }
  return trimmed;
}

export function parseFrontmatter(raw: string): { data: Record<string, unknown>; body: string } {
  const normalized = raw.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) {
    return { data: {}, body: normalized };
  }
  const endIdx = normalized.indexOf("\n---\n", 4);
  const eofEndIdx = endIdx < 0 && normalized.endsWith("\n---") ? normalized.length - 4 : endIdx;
  if (eofEndIdx < 0) {
    return { data: {}, body: normalized };
  }

  const fmText = normalized.slice(4, eofEndIdx);
  const bodyStart = endIdx >= 0 ? endIdx + 5 : normalized.length;
  const body = normalized.slice(bodyStart).replace(/^\n+/, "").replace(/\n+$/, "");
  const data: Record<string, unknown> = {};
  const lines = fmText.split("\n");

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const match = line.match(/^([A-Za-z0-9_.-]+):\s*(.*)$/);
    if (!match) continue;
    const key = match[1]!;
    const rest = match[2] ?? "";

    if (rest === "|" || rest === ">") {
      const blockLines: string[] = [];
      let j = i + 1;
      while (j < lines.length && (/^\s+/.test(lines[j]!) || lines[j] === "")) {
        blockLines.push((lines[j] ?? "").replace(/^ {1,2}/, ""));
        j += 1;
      }
      i = j - 1;
      data[key] =
        rest === ">" ? blockLines.join(" ").trim() : blockLines.join("\n").replace(/\n+$/, "");
      continue;
    }

    if (rest === "") {
      const items: unknown[] = [];
      let j = i + 1;
      while (j < lines.length) {
        const listMatch = lines[j]!.match(/^\s+-\s+(.*)$/);
        if (!listMatch) break;
        items.push(parseYamlScalar(listMatch[1] ?? ""));
        j += 1;
      }
      if (items.length > 0) {
        data[key] = items;
        i = j - 1;
        continue;
      }
      data[key] = "";
      continue;
    }

    data[key] = parseYamlScalar(rest);
  }

  return { data, body };
}

export function sanitizeArchiveFolderName(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .replace(/[/\\<>:"|?*\p{Cc}]/gu, "-")
    .replace(/\.{2,}/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || fallback;
}

export function allocateUniqueFolderName(raw: string, fallback: string, used: Set<string>): string {
  const base = sanitizeArchiveFolderName(raw, fallback);
  if (!used.has(base)) {
    used.add(base);
    return base;
  }
  let n = 2;
  while (used.has(`${base}-${n}`)) {
    n += 1;
  }
  const candidate = `${base}-${n}`;
  used.add(candidate);
  return candidate;
}

export function resolveArchiveRelativePath(baseDir: string, ref: string): string | null {
  const trimmed = ref.trim();
  if (
    !trimmed ||
    trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.startsWith("#") ||
    /^[a-z][a-z0-9+.-]*:/i.test(trimmed)
  ) {
    return null;
  }
  const cleanRef = trimmed.split(/[?#]/)[0] ?? "";
  if (!cleanRef) return null;

  const stack = baseDir ? baseDir.split("/").filter(Boolean) : [];
  for (const seg of cleanRef.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (stack.length === 0) return null;
      stack.pop();
      continue;
    }
    stack.push(seg);
  }
  return stack.length > 0 ? stack.join("/") : null;
}

export function rewriteRelativeRefsInText(
  text: string,
  baseDir: string,
  urlByZipPath: ReadonlyMap<string, string>,
  urlRewriteMap: ReadonlyMap<string, string>,
): string {
  if (!text) return text;
  const resolveRef = (ref: string): string => {
    const direct = urlRewriteMap.get(ref);
    if (direct) return direct;
    const zipPath = resolveArchiveRelativePath(baseDir, ref);
    if (zipPath) {
      const mapped = urlByZipPath.get(zipPath);
      if (mapped) return mapped;
    }
    return ref;
  };

  let next = text.replace(MD_IMAGE_REF_RE, (_full, prefix: string, ref: string, suffix: string) => {
    return `${prefix}${resolveRef(ref)}${suffix}`;
  });
  next = next.replace(HTML_IMG_SRC_RE, (_full, prefix: string, quote: string, ref: string) => {
    return `${prefix}${quote}${resolveRef(ref)}${quote}`;
  });
  return next;
}
