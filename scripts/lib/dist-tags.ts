/// <reference types="bun" />

interface ParsedSemver {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: readonly string[];
}

const SEMVER_RE =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const NUMERIC_ID_RE = /^\d+$/;

function parseSemver(raw: string): ParsedSemver | null {
  const match = SEMVER_RE.exec(raw.trim());
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split(".") : [],
  };
}

function compareIdentifiers(a: string, b: string): number {
  const aNum = NUMERIC_ID_RE.test(a);
  const bNum = NUMERIC_ID_RE.test(b);
  if (aNum && bNum) return Number(a) - Number(b);
  if (aNum) return -1;
  if (bNum) return 1;
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * SemVer 2.0.0 comparator (ignoring build metadata).
 * Returns negative if a < b, 0 if equal, positive if a > b.
 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) {
    throw new Error(`Invalid semver comparison: "${a}" vs "${b}"`);
  }
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;

  const aPre = pa.prerelease;
  const bPre = pb.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;

  const len = Math.min(aPre.length, bPre.length);
  for (let i = 0; i < len; i++) {
    const diff = compareIdentifiers(aPre[i]!, bPre[i]!);
    if (diff !== 0) return diff;
  }
  return aPre.length - bPre.length;
}

/**
 * Monotonic stability ordering:
 *   release (latest) <= rc <= alpha (compat alias) <= nightly
 * Publishing to a channel fast-forwards every more-aggressive channel whose
 * current dist-tag is missing or strictly older than the published version.
 */
export const CHANNEL_CASCADE_TARGETS: Readonly<Record<string, readonly string[]>> = {
  latest: ["rc", "alpha", "nightly"],
  release: ["rc", "alpha", "nightly"],
  rc: ["alpha", "nightly"],
  alpha: ["nightly"],
  nightly: [],
};

export interface DistTagUpdatePlan {
  tagsToAdd: string[];
  skippedNewer: Array<{ tag: string; current: string }>;
}

export function computeDistTagUpdates(input: {
  publishedVersion: string;
  primaryTag: string;
  alreadyPublished: boolean;
  currentDistTags: Readonly<Record<string, string>>;
  explicitExtraTags?: readonly string[];
  cascade?: boolean;
}): DistTagUpdatePlan {
  const {
    publishedVersion,
    primaryTag,
    alreadyPublished,
    currentDistTags,
    explicitExtraTags = [],
    cascade = true,
  } = input;

  if (!parseSemver(publishedVersion)) {
    throw new Error(`Invalid published semver version: "${publishedVersion}"`);
  }

  const tagsToAdd: string[] = [];
  const seen = new Set<string>();
  const addTag = (tag: string) => {
    const clean = tag.trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    tagsToAdd.push(clean);
  };

  if (alreadyPublished && currentDistTags[primaryTag] !== publishedVersion) {
    addTag(primaryTag);
  }

  // `latest` and `release` are paired aliases for stable releases.
  if (primaryTag === "latest" && currentDistTags.release !== publishedVersion) {
    addTag("release");
  }

  const skippedNewer: Array<{ tag: string; current: string }> = [];
  if (cascade) {
    const targets = CHANNEL_CASCADE_TARGETS[primaryTag] ?? [];
    for (const tag of targets) {
      if (tag === primaryTag) continue;
      const cur = currentDistTags[tag]?.trim();
      if (!cur || !parseSemver(cur)) {
        addTag(tag);
        continue;
      }
      const cmp = compareSemver(publishedVersion, cur);
      if (cmp > 0) {
        addTag(tag);
      } else if (cur !== publishedVersion) {
        skippedNewer.push({ tag, current: cur });
      }
    }
  }

  for (const tag of explicitExtraTags) {
    const clean = tag.trim();
    if (!clean || clean === primaryTag) continue;
    if (currentDistTags[clean] !== publishedVersion) {
      addTag(clean);
    }
  }

  return { tagsToAdd, skippedNewer };
}

const NPM_NOT_FOUND_RE = /\b(?:E404|404 Not Found|is not in this registry|no matching version)\b/i;

export function parseNpmViewDistTagsOutput(input: {
  pkgName: string;
  exitCode: number | null;
  stdout: string;
  stderr: string;
}): Record<string, string> {
  const { pkgName, exitCode, stdout, stderr } = input;
  if (exitCode !== 0) {
    const combined = `${stderr}\n${stdout}`.trim();
    if (NPM_NOT_FOUND_RE.test(combined)) {
      return {};
    }
    throw new Error(
      `Failed to fetch dist-tags for ${pkgName} (exit ${exitCode ?? "unknown"}): ${combined.slice(0, 300) || "no output"}`,
    );
  }
  const trimmed = stdout.trim();
  if (!trimmed) {
    throw new Error(`Empty stdout returned by npm view ${pkgName} dist-tags --json`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(trimmed);
  } catch (err) {
    throw new Error(
      `Invalid JSON returned by npm view ${pkgName} dist-tags --json: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`Unexpected dist-tags payload for ${pkgName}`);
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === "string" && v.trim()) out[k] = v.trim();
  }
  return out;
}

export function fetchPackageDistTags(pkgName: string): Record<string, string> {
  const proc = Bun.spawnSync(["npm", "view", pkgName, "dist-tags", "--json"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  return parseNpmViewDistTagsOutput({
    pkgName,
    exitCode: proc.exitCode,
    stdout: proc.stdout.toString(),
    stderr: proc.stderr.toString(),
  });
}
