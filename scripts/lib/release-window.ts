import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";

export interface ReleaseWindowCommit {
  hash: string;
  timestampSec: number;
  subject: string;
  files: string[];
}

export interface ReleaseWindowInput {
  lastStableTag: string | null;
  pkgVersion: string;
  commits: readonly ReleaseWindowCommit[];
  nowSec: number;
  quietMinutes?: number;
  maxWaitMinutes?: number;
  settleMinutes?: number;
  force?: boolean;
  minVersion?: string | null;
  forceReleaseReason?: string | null;
}

export interface ReleaseWindowDecision {
  shouldRelease: boolean;
  reason: string;
  lastStableTag: string | null;
  nextVersion: string;
  eligibleCount: number;
  remainingMinutes: number;
  firstEligibleHash?: string;
  lastEligibleHash?: string;
}

const STABLE_TAG_RE = /^v(\d+)\.(\d+)\.(\d+)$/;
const BASE_SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)/;
const RELEASE_COMMIT_SUBJECT_RE =
  /^(?:(?:chore|feat|fix|ci|docs|refactor|build)\(release\):|chore:\s*bump\b|release(?:\([^)]*\))?:)/i;
const SHIPPABLE_PREFIX_RE = /^(?:packages|plugins|migrations)\//;
const SHIPPABLE_EXACT_RE = /^(?:worker-hooks\.ts|rin\.config\.ts)$/;
const TEST_FILE_RE = /(?:^|\/)__tests__\/|\.(?:test|spec)\.[cm]?[jt]sx?$/i;

export function isShippablePackagePath(filePath: string): boolean {
  const normalized = filePath.trim().replace(/^\/+/, "");
  if (!normalized) return false;
  if (normalized.toLowerCase().endsWith(".md")) return false;
  if (TEST_FILE_RE.test(normalized)) return false;
  return SHIPPABLE_PREFIX_RE.test(normalized) || SHIPPABLE_EXACT_RE.test(normalized);
}

export function isReleaseCommitSubject(subject: string): boolean {
  return RELEASE_COMMIT_SUBJECT_RE.test(subject.trim());
}

export const isReleaseBumpSubject = isReleaseCommitSubject;

export function isEligibleReleaseCommit(commit: {
  subject: string;
  files: readonly string[];
}): boolean {
  if (isReleaseCommitSubject(commit.subject)) return false;
  return commit.files.some(isShippablePackagePath);
}

export function parseStableTagVersion(tag: string): [number, number, number] | null {
  const match = tag.trim().match(STABLE_TAG_RE);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function parseBaseSemver(version: string): [number, number, number] | null {
  const match = version.trim().match(BASE_SEMVER_RE);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function compareTriples(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
): number {
  if (a[0] !== b[0]) return a[0] - b[0];
  if (a[1] !== b[1]) return a[1] - b[1];
  return a[2] - b[2];
}

export function formatTriple(v: readonly [number, number, number]): string {
  return `${v[0]}.${v[1]}.${v[2]}`;
}

export function pickHighestStableTag(tags: readonly string[]): string | null {
  let bestTag: string | null = null;
  let bestVer: [number, number, number] | null = null;
  for (const tag of tags) {
    const parsed = parseStableTagVersion(tag);
    if (!parsed) continue;
    if (!bestVer || compareTriples(parsed, bestVer) > 0) {
      bestVer = parsed;
      bestTag = tag.trim();
    }
  }
  return bestTag;
}

export function computeNextReleaseVersion(params: {
  lastStableTag: string | null;
  pkgVersion: string;
  minVersion?: string | null;
}): string {
  const candidates: Array<[number, number, number]> = [];
  const lastVer = params.lastStableTag ? parseStableTagVersion(params.lastStableTag) : null;
  if (lastVer) {
    candidates.push([lastVer[0], lastVer[1], lastVer[2] + 1]);
  }
  const pkgBase = parseBaseSemver(params.pkgVersion);
  if (pkgBase) {
    candidates.push(pkgBase);
  }
  if (params.minVersion) {
    const minBase = parseBaseSemver(params.minVersion);
    if (minBase) {
      candidates.push(minBase);
    }
  }
  if (candidates.length === 0) {
    throw new Error(
      `Unable to compute next release version from tag=${params.lastStableTag} pkg=${params.pkgVersion}`,
    );
  }
  let best = candidates[0]!;
  for (let i = 1; i < candidates.length; i += 1) {
    const candidate = candidates[i]!;
    if (compareTriples(candidate, best) > 0) {
      best = candidate;
    }
  }
  return formatTriple(best);
}

export function evaluateReleaseWindow(input: ReleaseWindowInput): ReleaseWindowDecision {
  const quietMinutes = input.quietMinutes ?? 120;
  const maxWaitMinutes = input.maxWaitMinutes ?? 480;
  const settleMinutes = input.settleMinutes ?? 10;
  const nextVersion = computeNextReleaseVersion({
    lastStableTag: input.lastStableTag,
    pkgVersion: input.pkgVersion,
    minVersion: input.minVersion,
  });

  const eligible = input.commits
    .filter(isEligibleReleaseCommit)
    .sort((a, b) => a.timestampSec - b.timestampSec);

  const first = eligible[0];
  const last = eligible[eligible.length - 1];
  const base = {
    lastStableTag: input.lastStableTag,
    nextVersion,
    eligibleCount: eligible.length,
    ...(first ? { firstEligibleHash: first.hash } : {}),
    ...(last ? { lastEligibleHash: last.hash } : {}),
  };

  const forceReleaseReason = input.forceReleaseReason?.trim();
  if (forceReleaseReason) {
    return { ...base, shouldRelease: true, reason: forceReleaseReason, remainingMinutes: 0 };
  }

  if (eligible.length === 0 || !first || !last) {
    return { ...base, shouldRelease: false, reason: "no-eligible-commits", remainingMinutes: 0 };
  }

  if (input.force) {
    return { ...base, shouldRelease: true, reason: "forced", remainingMinutes: 0 };
  }

  const lastAgeMin = (input.nowSec - last.timestampSec) / 60;
  const firstAgeMin = (input.nowSec - first.timestampSec) / 60;

  if (lastAgeMin >= quietMinutes) {
    return { ...base, shouldRelease: true, reason: "quiet-elapsed", remainingMinutes: 0 };
  }

  if (firstAgeMin >= maxWaitMinutes) {
    if (lastAgeMin < settleMinutes) {
      return {
        ...base,
        shouldRelease: false,
        reason: "max-wait-settling",
        remainingMinutes: Math.max(1, Math.ceil(settleMinutes - lastAgeMin)),
      };
    }
    return { ...base, shouldRelease: true, reason: "max-wait-reached", remainingMinutes: 0 };
  }

  const remainingQuiet = Math.ceil(quietMinutes - lastAgeMin);
  const remainingMaxWait = Math.ceil(maxWaitMinutes - firstAgeMin);
  return {
    ...base,
    shouldRelease: false,
    reason: "waiting-quiet",
    remainingMinutes: Math.max(1, Math.min(remainingQuiet, remainingMaxWait)),
  };
}

export function parseGitLogOutput(raw: string): ReleaseWindowCommit[] {
  const commits: ReleaseWindowCommit[] = [];
  const blocks = raw.split("===COMMIT===");
  for (const block of blocks) {
    const lines = block
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    if (lines.length < 3) continue;
    const hash = lines[0]!;
    const timestampSec = Number.parseInt(lines[1]!, 10);
    const subject = lines[2]!;
    if (!hash || !Number.isFinite(timestampSec)) continue;
    commits.push({
      hash,
      timestampSec,
      subject,
      files: lines.slice(3),
    });
  }
  return commits;
}

function runGit(args: readonly string[]): string {
  const proc = spawnSync("git", args, { encoding: "utf8" });
  if (proc.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${proc.stderr || proc.stdout}`);
  }
  return proc.stdout;
}

function parseCliArgs(argv: readonly string[]) {
  let quietMinutes = 120;
  let maxWaitMinutes = 480;
  let settleMinutes = 10;
  let force = false;
  let minVersion: string | null = null;
  let forceReleaseReason: string | null = null;
  let githubOutputPath: string | null = process.env.GITHUB_OUTPUT?.trim() || null;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--quiet-minutes" && argv[i + 1]) {
      quietMinutes = Number(argv[++i]);
    } else if (arg === "--max-wait-minutes" && argv[i + 1]) {
      maxWaitMinutes = Number(argv[++i]);
    } else if (arg === "--settle-minutes" && argv[i + 1]) {
      settleMinutes = Number(argv[++i]);
    } else if (arg === "--force") {
      force = true;
    } else if (arg === "--min-version" && argv[i + 1]) {
      minVersion = argv[++i]!.trim() || null;
    } else if (arg === "--force-reason" && argv[i + 1]) {
      forceReleaseReason = argv[++i]!.trim() || null;
    } else if (arg === "--github-output" && argv[i + 1]) {
      githubOutputPath = argv[++i]!.trim() || null;
    }
  }
  if (!Number.isFinite(quietMinutes) || quietMinutes < 0) {
    throw new Error(`Invalid --quiet-minutes: ${quietMinutes}`);
  }
  if (!Number.isFinite(maxWaitMinutes) || maxWaitMinutes < 0) {
    throw new Error(`Invalid --max-wait-minutes: ${maxWaitMinutes}`);
  }
  if (!Number.isFinite(settleMinutes) || settleMinutes < 0) {
    throw new Error(`Invalid --settle-minutes: ${settleMinutes}`);
  }
  return {
    quietMinutes,
    maxWaitMinutes,
    settleMinutes,
    force,
    minVersion,
    forceReleaseReason,
    githubOutputPath,
  };
}

function main(): void {
  const opts = parseCliArgs(process.argv.slice(2));
  const tagsRaw = runGit(["tag", "--list", "v*"]);
  const lastStableTag = pickHighestStableTag(tagsRaw.split(/\r?\n/));
  const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { version?: string };
  const pkgVersion = pkg.version?.trim() || "0.0.0";
  const range = lastStableTag ? `${lastStableTag}..HEAD` : "HEAD";
  const logRaw = runGit([
    "log",
    "--first-parent",
    "-m",
    "--reverse",
    "--format====COMMIT===%n%H%n%ct%n%s",
    "--name-only",
    range,
  ]);
  const commits = parseGitLogOutput(logRaw);
  const decision = evaluateReleaseWindow({
    lastStableTag,
    pkgVersion,
    commits,
    nowSec: Math.floor(Date.now() / 1000),
    quietMinutes: opts.quietMinutes,
    maxWaitMinutes: opts.maxWaitMinutes,
    settleMinutes: opts.settleMinutes,
    force: opts.force,
    minVersion: opts.minVersion,
    forceReleaseReason: opts.forceReleaseReason,
  });

  console.log(JSON.stringify(decision, null, 2));

  if (opts.githubOutputPath) {
    const lines = [
      `should_release=${decision.shouldRelease}`,
      `reason=${decision.reason}`,
      `next_version=${decision.nextVersion}`,
      `last_stable_tag=${decision.lastStableTag ?? ""}`,
      `eligible_count=${decision.eligibleCount}`,
      `remaining_minutes=${decision.remainingMinutes}`,
    ];
    appendFileSync(opts.githubOutputPath, `${lines.join("\n")}\n`, "utf8");
  }
}

if (import.meta.main) {
  main();
}
