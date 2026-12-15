/**
 * Split Markdown into top-level logical blocks separated by blank lines,
 * keeping fenced code blocks and display math blocks intact.
 */
export function splitMarkdownBlocks(md: string): string[] {
  const normalized = md.replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];

  const lines = normalized.split("\n");
  const blocks: string[] = [];
  let current: string[] = [];
  let fenceChar: string | null = null;
  let inDisplayMath = false;

  const flush = () => {
    const joined = current.join("\n").trim();
    if (joined) blocks.push(joined);
    current = [];
  };

  for (const line of lines) {
    const trimmed = line.trim();

    if (!inDisplayMath) {
      const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/);
      if (fenceMatch) {
        const marker = fenceMatch[1]![0]!;
        if (!fenceChar) {
          fenceChar = marker;
        } else if (fenceChar === marker && trimmed === marker.repeat(trimmed.length)) {
          fenceChar = null;
        }
        current.push(line);
        continue;
      }
    }

    if (!fenceChar && trimmed === "$$") {
      inDisplayMath = !inDisplayMath;
      current.push(line);
      continue;
    }

    if (!fenceChar && !inDisplayMath && trimmed === "") {
      flush();
      continue;
    }

    current.push(line);
  }

  flush();
  return blocks;
}

export function joinMarkdownBlocks(blocks: ReadonlyArray<string>): string {
  return blocks
    .map((b) => b.trim())
    .filter(Boolean)
    .join("\n\n");
}

/**
 * Extract unique image URLs from Markdown `![alt](url)` and HTML `<img src="...">` in order.
 */
export function extractImagesFromMarkdown(md: string): string[] {
  if (!md) return [];
  const urls: string[] = [];
  const seen = new Set<string>();

  const pushUrl = (raw: string | undefined) => {
    if (!raw) return;
    const cleaned = raw.trim().replace(/^<|>$/g, "");
    if (!cleaned || seen.has(cleaned)) return;
    if (/^(?:https?:\/\/|\/)/i.test(cleaned)) {
      seen.add(cleaned);
      urls.push(cleaned);
    }
  };

  const mdImageRe = /!\[[^\]]*\]\(\s*(<[^>]+>|[^\s)]+)(?:\s+["'][^"']*["'])?\s*\)/g;
  for (const match of md.matchAll(mdImageRe)) {
    pushUrl(match[1]);
  }

  const htmlImgRe = /<img\b[^>]*?\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi;
  for (const match of md.matchAll(htmlImgRe)) {
    pushUrl(match[1] ?? match[2] ?? match[3]);
  }

  return urls;
}
