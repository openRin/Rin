import type { MediaReferenceKind } from "@openrin/contracts";
import { encodeStorageKey } from "@openrin/server/storage";

export interface RawMediaRow {
  id: number;
  key: string;
  url: string;
  mime_type: string;
  size_bytes: number;
  width?: number | null;
  height?: number | null;
  storage_backend: "r2" | "s3";
  uploader_id: number | null;
  created_at: string;
}

export interface RawMediaVariantRow {
  id: number;
  asset_id: number;
  preset: string;
  width: number;
  height: number;
  key: string;
  url: string;
  mime_type: string;
  size_bytes: number;
  created_at: string;
}

export interface RawSettingRow {
  key: string;
  value_json: string;
}

export const SETTING_KEY_TO_KIND: Record<string, MediaReferenceKind> = {
  "site.avatar": "site_avatar",
  "site.favicon": "site_favicon",
  "site.footer": "site_footer",
  "friends.notice": "friends_notice",
};

const INDEXED_NEEDLE_RE = /^[^\s"'<>()[\]\\`]+\.([a-z0-9]{1,8})$/i;

function buildMinimalNeedles(asset: RawMediaRow): string[] {
  const unique: string[] = [];
  for (const item of [asset.url, `/blob/${encodeStorageKey(asset.key)}`, asset.key]) {
    if (item && !unique.includes(item)) {
      unique.push(item);
    }
  }
  return unique.filter(
    (needle, i) => !unique.some((other, j) => i !== j && needle.includes(other)),
  );
}

function extractBasename(value: string): string {
  const slashIdx = value.lastIndexOf("/");
  return (slashIdx >= 0 ? value.slice(slashIdx + 1) : value).toLowerCase();
}

interface IndexedNeedle {
  assetIdx: number;
  needle: string;
}

export function createAssetMatcher(mediaRows: readonly RawMediaRow[]) {
  const extSet = new Set<string>();
  const byBasename = new Map<string, IndexedNeedle[]>();
  const fallbackNeedles: IndexedNeedle[] = [];

  for (let assetIdx = 0; assetIdx < mediaRows.length; assetIdx++) {
    for (const needle of buildMinimalNeedles(mediaRows[assetIdx]!)) {
      const m = INDEXED_NEEDLE_RE.exec(needle);
      if (m) {
        extSet.add(m[1]!.toLowerCase());
        const base = extractBasename(needle);
        const bucket = byBasename.get(base);
        if (bucket) bucket.push({ assetIdx, needle });
        else byBasename.set(base, [{ assetIdx, needle }]);
      } else {
        fallbackNeedles.push({ assetIdx, needle });
      }
    }
  }

  const tokenRe =
    extSet.size > 0
      ? new RegExp(
          `[^\\s"'<>()\\[\\]\\\\\`]+\\.(?:${[...extSet].sort().join("|")})(?![a-z0-9])`,
          "gi",
        )
      : null;

  return function scanText(text: string, matched: Set<number>): void {
    if (!text) return;
    if (tokenRe) {
      tokenRe.lastIndex = 0;
      let match: RegExpExecArray | null = tokenRe.exec(text);
      while (match !== null) {
        const token = match[0];
        const candidates = byBasename.get(extractBasename(token));
        if (candidates) {
          for (const { assetIdx, needle } of candidates) {
            if (!matched.has(assetIdx) && token.includes(needle)) {
              matched.add(assetIdx);
            }
          }
        }
        match = tokenRe.exec(text);
      }
    }
    for (const { assetIdx, needle } of fallbackNeedles) {
      if (!matched.has(assetIdx) && text.includes(needle)) {
        matched.add(assetIdx);
      }
    }
  };
}
