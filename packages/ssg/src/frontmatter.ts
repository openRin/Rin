export interface ParsedFrontmatter {
  data: Record<string, unknown>;
  body: string;
}

function parseScalar(raw: string): unknown {
  const trimmed = raw.trim();
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (trimmed === "null" || trimmed === "~") return null;
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) return Number(trimmed);
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    const inner = trimmed.slice(1, -1).trim();
    if (!inner) return [];
    return inner.split(",").map((part) => parseScalar(part));
  }
  return trimmed;
}

export function parseFrontmatter(raw: string): ParsedFrontmatter {
  const normalized = raw.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) {
    return { data: {}, body: raw };
  }

  const endIdx = normalized.indexOf("\n---", 4);
  if (endIdx === -1) {
    return { data: {}, body: raw };
  }

  const afterFence = normalized.slice(endIdx + 4);
  if (afterFence.length > 0 && !afterFence.startsWith("\n")) {
    return { data: {}, body: raw };
  }

  const yamlBlock = normalized.slice(4, endIdx);
  const body = afterFence.startsWith("\n") ? afterFence.slice(1) : afterFence;
  const data: Record<string, unknown> = {};

  let currentArrayKey: string | null = null;
  for (const line of yamlBlock.split("\n")) {
    if (!line.trim() || line.trim().startsWith("#")) continue;

    const listMatch = line.match(/^\s*-\s+(.*)$/);
    if (listMatch && currentArrayKey) {
      const existing = data[currentArrayKey];
      if (Array.isArray(existing)) {
        existing.push(parseScalar(listMatch[1] ?? ""));
      }
      continue;
    }

    currentArrayKey = null;
    const kvMatch = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!kvMatch) continue;

    const key = kvMatch[1]!;
    const rawValue = (kvMatch[2] ?? "").trim();
    if (!rawValue) {
      const arr: unknown[] = [];
      data[key] = arr;
      currentArrayKey = key;
    } else {
      data[key] = parseScalar(rawValue);
    }
  }

  return { data, body };
}
