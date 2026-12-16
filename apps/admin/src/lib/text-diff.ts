export interface TextDiffSegment {
  type: "equal" | "removed" | "added";
  text: string;
}

export interface SplitTextDiff {
  oldSegments: TextDiffSegment[];
  newSegments: TextDiffSegment[];
}

const TOKEN_RE = /\s+|[A-Za-z0-9_]+|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|./gu;
const MAX_LCS_CELLS = 40_000;

function tokenize(text: string): string[] {
  return text.match(TOKEN_RE) ?? [];
}

function pushSegment(list: TextDiffSegment[], type: TextDiffSegment["type"], text: string): void {
  if (!text) return;
  const last = list[list.length - 1];
  if (last && last.type === type) {
    last.text += text;
  } else {
    list.push({ type, text });
  }
}

export function computeTextDiff(oldText: string, newText: string): SplitTextDiff {
  if (oldText === newText) {
    const segs: TextDiffSegment[] = oldText ? [{ type: "equal", text: oldText }] : [];
    return { oldSegments: segs, newSegments: [...segs] };
  }
  if (!oldText) {
    return {
      oldSegments: [],
      newSegments: newText ? [{ type: "added", text: newText }] : [],
    };
  }
  if (!newText) {
    return {
      oldSegments: [{ type: "removed", text: oldText }],
      newSegments: [],
    };
  }

  const a = tokenize(oldText);
  const b = tokenize(newText);

  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const aMid = a.slice(prefix, a.length - suffix);
  const bMid = b.slice(prefix, b.length - suffix);

  const oldSegments: TextDiffSegment[] = [];
  const newSegments: TextDiffSegment[] = [];
  const prefixText = a.slice(0, prefix).join("");
  if (prefixText) {
    pushSegment(oldSegments, "equal", prefixText);
    pushSegment(newSegments, "equal", prefixText);
  }

  if (aMid.length === 0) {
    pushSegment(newSegments, "added", bMid.join(""));
  } else if (bMid.length === 0) {
    pushSegment(oldSegments, "removed", aMid.join(""));
  } else if (aMid.length * bMid.length > MAX_LCS_CELLS) {
    pushSegment(oldSegments, "removed", aMid.join(""));
    pushSegment(newSegments, "added", bMid.join(""));
  } else {
    const m = aMid.length;
    const n = bMid.length;
    const stride = n + 1;
    const dp = new Uint16Array((m + 1) * stride);

    for (let i = m - 1; i >= 0; i -= 1) {
      const rowOffset = i * stride;
      const nextRowOffset = (i + 1) * stride;
      for (let j = n - 1; j >= 0; j -= 1) {
        if (aMid[i] === bMid[j]) {
          dp[rowOffset + j] = dp[nextRowOffset + j + 1]! + 1;
        } else {
          const down = dp[nextRowOffset + j]!;
          const right = dp[rowOffset + j + 1]!;
          dp[rowOffset + j] = Math.max(down, right);
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (aMid[i] === bMid[j]) {
        const tok = aMid[i]!;
        pushSegment(oldSegments, "equal", tok);
        pushSegment(newSegments, "equal", tok);
        i += 1;
        j += 1;
      } else if (dp[(i + 1) * stride + j]! >= dp[i * stride + j + 1]!) {
        pushSegment(oldSegments, "removed", aMid[i]!);
        i += 1;
      } else {
        pushSegment(newSegments, "added", bMid[j]!);
        j += 1;
      }
    }
    while (i < m) {
      pushSegment(oldSegments, "removed", aMid[i]!);
      i += 1;
    }
    while (j < n) {
      pushSegment(newSegments, "added", bMid[j]!);
      j += 1;
    }
  }

  const suffixText = suffix > 0 ? a.slice(a.length - suffix).join("") : "";
  if (suffixText) {
    pushSegment(oldSegments, "equal", suffixText);
    pushSegment(newSegments, "equal", suffixText);
  }

  return { oldSegments, newSegments };
}
