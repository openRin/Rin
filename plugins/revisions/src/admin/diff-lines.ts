export interface DiffLine {
  kind: "unchanged" | "added" | "removed";
  text: string;
}

export interface LineDiffResult {
  lines: DiffLine[];
  added: number;
  removed: number;
  truncated: boolean;
}

const MAX_DIFF_LINES = 4000;
const MAX_DP_CELLS = 2_000_000;

export function diffLines(before: string, after: string): LineDiffResult {
  const a = before ? before.replace(/\r\n/g, "\n").split("\n") : [];
  const b = after ? after.replace(/\r\n/g, "\n").split("\n") : [];
  if (a.length === 0 && b.length === 0) {
    return { lines: [], added: 0, removed: 0, truncated: false };
  }

  let prefix = 0;
  const minLen = Math.min(a.length, b.length);
  while (prefix < minLen && a[prefix] === b[prefix]) prefix++;

  let suffix = 0;
  while (suffix < minLen - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) {
    suffix++;
  }

  const midA = a.slice(prefix, a.length - suffix);
  const midB = b.slice(prefix, b.length - suffix);
  const lines: DiffLine[] = a.slice(0, prefix).map((text) => ({ kind: "unchanged", text }));
  let added = 0;
  let removed = 0;
  const push = (kind: DiffLine["kind"], text: string) => {
    lines.push({ kind, text });
    if (kind === "added") added++;
    else if (kind === "removed") removed++;
  };

  const m = midA.length;
  const n = midB.length;
  const truncated = a.length + b.length > MAX_DIFF_LINES || m * n > MAX_DP_CELLS;

  if (truncated) {
    for (const text of midA) push("removed", text);
    for (const text of midB) push("added", text);
  } else if (m > 0 || n > 0) {
    const stride = n + 1;
    const dp = new Int32Array((m + 1) * stride);
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        dp[i * stride + j] =
          midA[i] === midB[j]
            ? dp[(i + 1) * stride + (j + 1)]! + 1
            : Math.max(dp[(i + 1) * stride + j]!, dp[i * stride + (j + 1)]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        push("unchanged", midA[i++]!);
        j++;
      } else if (dp[(i + 1) * stride + j]! >= dp[i * stride + (j + 1)]!) {
        push("removed", midA[i++]!);
      } else {
        push("added", midB[j++]!);
      }
    }
    while (i < m) push("removed", midA[i++]!);
    while (j < n) push("added", midB[j++]!);
  }

  for (let k = a.length - suffix; k < a.length; k++) push("unchanged", a[k]!);
  return { lines, added, removed, truncated };
}
