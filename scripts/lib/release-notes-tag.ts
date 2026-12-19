/// <reference types="bun" />

interface ParsedSemverTag {
  readonly raw: string;
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: readonly string[];
}

const SEMVER_TAG_RE =
  /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
const NUMERIC_ID_RE = /^\d+$/;
const IGNORED_PRERELEASE_ID_RE = /^(?:nightly|dev)(?:\d.*)?$/i;

function parseSemverTag(tag: string): ParsedSemverTag | null {
  const trimmed = tag.trim();
  const match = SEMVER_TAG_RE.exec(trimmed);
  if (!match) return null;
  const [, major, minor, patch, prereleaseRaw] = match;
  return {
    raw: trimmed,
    major: Number(major),
    minor: Number(minor),
    patch: Number(patch),
    prerelease: prereleaseRaw ? prereleaseRaw.split(".") : [],
  };
}

function isIgnoredTag(parsed: ParsedSemverTag): boolean {
  if (parsed.raw.includes("-nightly") || parsed.raw.includes("-dev")) {
    return true;
  }
  return parsed.prerelease.some((id) => IGNORED_PRERELEASE_ID_RE.test(id));
}

function compareIdentifiers(a: string, b: string): number {
  const aNumeric = NUMERIC_ID_RE.test(a);
  const bNumeric = NUMERIC_ID_RE.test(b);
  if (aNumeric && bNumeric) {
    return Number(a) - Number(b);
  }
  if (aNumeric) return -1;
  if (bNumeric) return 1;
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function compareParsed(a: ParsedSemverTag, b: ParsedSemverTag): number {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  if (a.patch !== b.patch) return a.patch - b.patch;

  const aPre = a.prerelease;
  const bPre = b.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;

  const len = Math.min(aPre.length, bPre.length);
  for (let i = 0; i < len; i++) {
    const idA = aPre[i];
    const idB = bPre[i];
    if (idA === undefined || idB === undefined) break;
    const diff = compareIdentifiers(idA, idB);
    if (diff !== 0) return diff;
  }
  return aPre.length - bPre.length;
}

export function pickPreviousReleaseTag(
  tags: readonly string[],
  currentTag: string,
  channel: string,
): string | null {
  if (channel !== "release" && channel !== "alpha" && channel !== "rc") {
    return null;
  }
  const normalizedCurrent = currentTag.trim();
  const current = parseSemverTag(normalizedCurrent);
  if (!current) return null;

  let best: ParsedSemverTag | null = null;
  for (const rawTag of tags) {
    const tag = rawTag.trim();
    if (!tag || tag === normalizedCurrent || !tag.startsWith("v")) continue;
    const parsed = parseSemverTag(tag);
    if (!parsed || isIgnoredTag(parsed)) continue;
    if (channel === "release" && parsed.prerelease.length > 0) continue;
    if (compareParsed(parsed, current) >= 0) continue;
    if (!best || compareParsed(parsed, best) > 0) {
      best = parsed;
    }
  }
  return best ? best.raw : null;
}

if (import.meta.main) {
  const [currentTag = "", channel = ""] = process.argv.slice(2);
  if (!currentTag || !channel) {
    console.error("Usage: bun scripts/lib/release-notes-tag.ts <current-tag> <channel>");
    process.exit(1);
  }
  const proc = Bun.spawnSync(["git", "tag", "--list", "v*"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) {
    console.error(proc.stderr.toString().trim() || "Failed to list git tags");
    process.exit(proc.exitCode || 1);
  }
  const tags = proc.stdout.toString().split(/\r?\n/);
  const previous = pickPreviousReleaseTag(tags, currentTag, channel);
  if (previous) {
    console.log(previous);
  }
}
