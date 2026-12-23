import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import type {
  CodeHealthHotspot,
  CodeHealthReport,
  CodeHealthSubsystem,
  CodeHealthSummary,
  CrossPluginPattern,
  JscpdCloneSummary,
  JscpdSummary,
  KnipSummary,
  KnipTopFile,
} from "./types.ts";

const DEFAULT_CHURN_WINDOW_DAYS = 30;
const HOTSPOT_LIMIT = 10;
const SUBSYSTEM_LIMIT = 10;
const SUBSYSTEM_MIN_FILES = 3;
const SUBSYSTEM_MIN_LOC = 400;
const SUBSYSTEM_TINY_FILE_LOC = 80;
const CROSS_PLUGIN_PATTERN_LIMIT = 10;
const CROSS_PLUGIN_MIN_COUNT = 3;
const CROSS_PLUGIN_MIN_LOC = 60;
const KNIP_TOP_FILES_LIMIT = 10;
const JSCPD_TOP_CLONES_LIMIT = 10;
const HOTSPOT_MIN_LOC = 100;

const SOURCE_EXT_RE = /\.(ts|tsx|js|jsx)$/;
const TRACKED_PREFIX_RE = /^(packages|plugins|scripts|tests)\//;
const EXCLUDED_PATH_RE = /(^|\/)(node_modules|dist|\.rin|\.turbo|migrations)\/|\.d\.ts$/;
const TEST_PATH_RE = /(\.test\.|\.spec\.|\/__tests__\/|^tests\/|\/tests\/|\/test\/)/;
const HOTSPOT_EXCLUDE_RE = /^scripts\/bench\/dashboard-.*\.ts$/;
const SUBSYSTEM_RE = /^((?:packages|plugins)\/[^/]+\/src)\/(?:([^/]+)\/)?/;
const CROSS_PLUGIN_FILE_RE = /^plugins\/[^/]+\/(src\/.+)$/;
const CROSS_PLUGIN_EXCLUDE_RE = /(^|\/)i18n\/(dictionaries|errors)\//;
const BRANCH_TOKEN_RE = /if\s*\(|\belse\s|\bswitch\s|\bcase\s|\s\?\s|\bcatch\s|&&|\|\|/g;

export type SourcePathKind = "src" | "test" | "ignore";

export function classifySourcePath(relPath: string): SourcePathKind {
  const norm = relPath.replace(/\\/g, "/");
  if (!SOURCE_EXT_RE.test(norm)) return "ignore";
  if (!TRACKED_PREFIX_RE.test(norm)) return "ignore";
  if (EXCLUDED_PATH_RE.test(norm)) return "ignore";
  return TEST_PATH_RE.test(norm) ? "test" : "src";
}

export function countBranches(content: string): number {
  let count = 0;
  for (const line of content.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("//") || trimmed.startsWith("*")) continue;
    const matches = line.match(BRANCH_TOKEN_RE);
    if (matches) count += matches.length;
  }
  return count;
}

export function countLines(content: string): number {
  if (!content) return 0;
  let count = 1;
  for (let i = 0; i < content.length; i += 1) {
    if (content.charCodeAt(i) === 10) count += 1;
  }
  if (content.endsWith("\n")) count -= 1;
  return count;
}

export function computeHotspots(
  files: ReadonlyArray<{ file: string; loc: number; branches: number }>,
  churnByFile: ReadonlyMap<string, number>,
  limit = HOTSPOT_LIMIT,
): CodeHealthHotspot[] {
  const rows: CodeHealthHotspot[] = [];
  for (const f of files) {
    if (HOTSPOT_EXCLUDE_RE.test(f.file)) continue;
    const churn = churnByFile.get(f.file) ?? 0;
    if (churn <= 0 || f.loc < HOTSPOT_MIN_LOC) continue;
    const score = Math.round(churn * f.loc * (1 + f.branches / Math.max(f.loc, 1)));
    rows.push({ file: f.file, score, churn, loc: f.loc, branches: f.branches });
  }
  rows.sort((a, b) => b.score - a.score || b.loc - a.loc || a.file.localeCompare(b.file));
  return rows.slice(0, limit);
}

export function computeSubsystems(
  files: ReadonlyArray<{ file: string; loc: number; branches: number }>,
  churnByFile: ReadonlyMap<string, number>,
  limit = SUBSYSTEM_LIMIT,
): CodeHealthSubsystem[] {
  const buckets = new Map<
    string,
    { files: number; tinyFiles: number; loc: number; branches: number; churn: number }
  >();
  for (const f of files) {
    if (classifySourcePath(f.file) !== "src") continue;
    const match = SUBSYSTEM_RE.exec(f.file);
    if (!match) continue;
    const subsystem = match[2] ? `${match[1]}/${match[2]}` : match[1]!;
    let bucket = buckets.get(subsystem);
    if (!bucket) {
      bucket = { files: 0, tinyFiles: 0, loc: 0, branches: 0, churn: 0 };
      buckets.set(subsystem, bucket);
    }
    bucket.files += 1;
    if (f.loc < SUBSYSTEM_TINY_FILE_LOC) bucket.tinyFiles += 1;
    bucket.loc += f.loc;
    bucket.branches += f.branches;
    bucket.churn += churnByFile.get(f.file) ?? 0;
  }

  const rows: CodeHealthSubsystem[] = [];
  for (const [subsystem, b] of buckets) {
    if (b.files < SUBSYSTEM_MIN_FILES || b.loc < SUBSYSTEM_MIN_LOC) continue;
    const score = Math.round(
      b.loc *
        (1 + b.branches / Math.max(b.loc, 1)) *
        (1 + b.tinyFiles / Math.max(b.files, 1)) *
        Math.log2(b.files + 1),
    );
    rows.push({
      subsystem,
      files: b.files,
      tinyFiles: b.tinyFiles,
      loc: b.loc,
      branches: b.branches,
      churn: b.churn,
      score,
    });
  }
  rows.sort((a, b) => b.score - a.score || b.loc - a.loc || a.subsystem.localeCompare(b.subsystem));
  return rows.slice(0, limit);
}

export function computeCrossPluginPatterns(
  files: ReadonlyArray<{ file: string; loc: number }>,
  limit = CROSS_PLUGIN_PATTERN_LIMIT,
): CrossPluginPattern[] {
  const buckets = new Map<string, { totalLoc: number; files: string[] }>();
  for (const f of files) {
    if (classifySourcePath(f.file) !== "src") continue;
    const match = CROSS_PLUGIN_FILE_RE.exec(f.file);
    if (!match) continue;
    const pattern = match[1]!;
    if (CROSS_PLUGIN_EXCLUDE_RE.test(pattern)) continue;
    let bucket = buckets.get(pattern);
    if (!bucket) {
      bucket = { totalLoc: 0, files: [] };
      buckets.set(pattern, bucket);
    }
    bucket.totalLoc += f.loc;
    bucket.files.push(f.file);
  }

  const rows: CrossPluginPattern[] = [];
  for (const [pattern, b] of buckets) {
    if (b.files.length < CROSS_PLUGIN_MIN_COUNT || b.totalLoc < CROSS_PLUGIN_MIN_LOC) continue;
    rows.push({
      pattern,
      count: b.files.length,
      totalLoc: b.totalLoc,
      files: [...b.files].sort(),
    });
  }
  rows.sort(
    (a, b) => b.totalLoc - a.totalLoc || b.count - a.count || a.pattern.localeCompare(b.pattern),
  );
  return rows.slice(0, limit);
}

interface RawKnipIssue {
  file?: unknown;
  files?: unknown[];
  exports?: unknown[];
  types?: unknown[];
  dependencies?: unknown[];
  devDependencies?: unknown[];
  unlisted?: unknown[];
  duplicates?: unknown[];
}

export function parseKnipJson(rawJson: string): KnipSummary {
  const parsed = JSON.parse(rawJson) as { issues?: RawKnipIssue[] };
  const issues = Array.isArray(parsed?.issues) ? parsed.issues : [];
  let unusedFiles = 0;
  let unusedExports = 0;
  let unusedTypes = 0;
  let unusedDeps = 0;
  let unlistedDeps = 0;
  let duplicates = 0;
  const topCandidates: KnipTopFile[] = [];

  for (const item of issues) {
    const file = typeof item.file === "string" ? item.file.replace(/\\/g, "/") : "";
    const nFiles = Array.isArray(item.files) ? item.files.length : 0;
    const nExports = Array.isArray(item.exports) ? item.exports.length : 0;
    const nTypes = Array.isArray(item.types) ? item.types.length : 0;
    const nDeps =
      (Array.isArray(item.dependencies) ? item.dependencies.length : 0) +
      (Array.isArray(item.devDependencies) ? item.devDependencies.length : 0);
    const nUnlisted = Array.isArray(item.unlisted) ? item.unlisted.length : 0;
    const nDup = Array.isArray(item.duplicates) ? item.duplicates.length : 0;

    unusedFiles += nFiles;
    unusedExports += nExports;
    unusedTypes += nTypes;
    unusedDeps += nDeps;
    unlistedDeps += nUnlisted;
    duplicates += nDup;

    const totalForFile = nFiles + nExports + nTypes + nDeps + nUnlisted + nDup;
    if (file && totalForFile > 0) {
      const kinds: string[] = [];
      if (nFiles > 0) kinds.push("files");
      if (nExports > 0) kinds.push("exports");
      if (nTypes > 0) kinds.push("types");
      if (nDeps > 0) kinds.push("deps");
      if (nUnlisted > 0) kinds.push("unlisted");
      if (nDup > 0) kinds.push("duplicates");
      topCandidates.push({ file, issues: totalForFile, kinds });
    }
  }

  topCandidates.sort((a, b) => b.issues - a.issues || a.file.localeCompare(b.file));
  const totalIssues =
    unusedFiles + unusedExports + unusedTypes + unusedDeps + unlistedDeps + duplicates;

  return {
    available: true,
    totalIssues,
    unusedFiles,
    unusedExports,
    unusedTypes,
    unusedDeps,
    unlistedDeps,
    duplicates,
    topFiles: topCandidates.slice(0, KNIP_TOP_FILES_LIMIT),
  };
}

interface RawJscpdFileRef {
  name?: unknown;
  startLoc?: { line?: unknown };
  endLoc?: { line?: unknown };
  start?: unknown;
  end?: unknown;
}

interface RawJscpdDuplicate {
  lines?: unknown;
  firstFile?: RawJscpdFileRef;
  secondFile?: RawJscpdFileRef;
}

function readLineNum(primary: unknown, fallback: unknown): number {
  if (typeof primary === "number" && Number.isFinite(primary)) return primary;
  if (typeof fallback === "number" && Number.isFinite(fallback)) return fallback;
  return 0;
}

function normalizeClonePath(raw: unknown, rinRoot?: string): string {
  if (typeof raw !== "string") return "";
  const norm = raw.replace(/\\/g, "/");
  if (!rinRoot) return norm;
  const rootNorm = rinRoot.replace(/\\/g, "/").replace(/\/$/, "");
  if (norm.startsWith(`${rootNorm}/`)) return norm.slice(rootNorm.length + 1);
  if (norm.startsWith("/")) {
    const rel = relative(rinRoot, norm).replace(/\\/g, "/");
    if (!rel.startsWith("..")) return rel;
  }
  return norm;
}

export function parseJscpdJson(rawJson: string, rinRoot?: string): JscpdSummary {
  const parsed = JSON.parse(rawJson) as {
    statistics?: {
      total?: {
        clones?: unknown;
        duplicatedLines?: unknown;
        lines?: unknown;
        percentage?: unknown;
      };
    };
    duplicates?: RawJscpdDuplicate[];
  };
  const total = parsed?.statistics?.total;
  const clones = Number(total?.clones ?? 0) || 0;
  const duplicatedLines = Number(total?.duplicatedLines ?? 0) || 0;
  const totalLines = Number(total?.lines ?? 0) || 0;
  const rawPct = Number(total?.percentage ?? 0);
  const percentage = Number.isFinite(rawPct) ? Math.round(rawPct * 100) / 100 : 0;

  const rawDupes = Array.isArray(parsed?.duplicates) ? parsed.duplicates : [];
  const topClones: JscpdCloneSummary[] = rawDupes
    .map((d) => ({
      firstFile: normalizeClonePath(d.firstFile?.name, rinRoot),
      firstStartLine: readLineNum(d.firstFile?.startLoc?.line, d.firstFile?.start),
      firstEndLine: readLineNum(d.firstFile?.endLoc?.line, d.firstFile?.end),
      secondFile: normalizeClonePath(d.secondFile?.name, rinRoot),
      secondStartLine: readLineNum(d.secondFile?.startLoc?.line, d.secondFile?.start),
      secondEndLine: readLineNum(d.secondFile?.endLoc?.line, d.secondFile?.end),
      lines: Number(d.lines ?? 0) || 0,
    }))
    .filter((d) => d.firstFile && d.secondFile && d.lines > 0)
    .sort(
      (a, b) =>
        b.lines - a.lines ||
        a.firstFile.localeCompare(b.firstFile) ||
        a.secondFile.localeCompare(b.secondFile),
    )
    .slice(0, JSCPD_TOP_CLONES_LIMIT);

  return {
    available: true,
    clones,
    duplicatedLines,
    totalLines,
    percentage,
    topClones,
  };
}

function runCommand(
  cmd: string[],
  cwd: string,
): { ok: boolean; stdout: string; stderr: string; exitCode: number } {
  const proc = Bun.spawnSync({
    cmd,
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    ok: proc.exitCode === 0,
    stdout: proc.stdout.toString("utf8"),
    stderr: proc.stderr.toString("utf8"),
    exitCode: proc.exitCode,
  };
}

function resolveLocalBin(rinRoot: string, name: string): string[] {
  const localBin = join(rinRoot, "node_modules/.bin", name);
  if (existsSync(localBin)) return [localBin];
  return ["bunx", "--bun", name];
}

function collectChurnMap(rinRoot: string, days: number): Map<string, number> {
  const churn = new Map<string, number>();
  const res = runCommand(
    ["git", "log", `--since=${days} days ago`, "--name-only", "--pretty=format:"],
    rinRoot,
  );
  if (!res.ok) {
    console.warn(`[bench:health] git log failed (exit ${res.exitCode}): ${res.stderr.trim()}`);
    return churn;
  }
  for (const rawLine of res.stdout.split("\n")) {
    const file = rawLine.trim().replace(/\\/g, "/");
    if (!file || classifySourcePath(file) !== "src") continue;
    churn.set(file, (churn.get(file) ?? 0) + 1);
  }
  return churn;
}

function runKnip(rinRoot: string): KnipSummary {
  try {
    const cmd = [...resolveLocalBin(rinRoot, "knip"), "--reporter", "json", "--no-exit-code"];
    const res = runCommand(cmd, rinRoot);
    const trimmed = res.stdout.trim();
    if (!trimmed) {
      const msg = res.stderr.trim() || `knip exited with code ${res.exitCode}`;
      console.warn(`[bench:health] knip unavailable: ${msg}`);
      return {
        available: false,
        error: msg.slice(0, 200),
        totalIssues: 0,
        unusedFiles: 0,
        unusedExports: 0,
        unusedTypes: 0,
        unusedDeps: 0,
        unlistedDeps: 0,
        duplicates: 0,
        topFiles: [],
      };
    }
    return parseKnipJson(trimmed);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[bench:health] knip failed: ${msg}`);
    return {
      available: false,
      error: msg.slice(0, 200),
      totalIssues: 0,
      unusedFiles: 0,
      unusedExports: 0,
      unusedTypes: 0,
      unusedDeps: 0,
      unlistedDeps: 0,
      duplicates: 0,
      topFiles: [],
    };
  }
}

function runJscpd(rinRoot: string): JscpdSummary {
  const tmpDir = mkdtempSync(join(tmpdir(), "rin-jscpd-"));
  try {
    const ignore = [
      "**/node_modules/**",
      "**/dist/**",
      "**/.rin/**",
      "**/.turbo/**",
      "**/*.test.*",
      "**/*.spec.*",
      "**/__tests__/**",
      "**/migrations/**",
      "**/scripts/bench/dashboard-*.ts",
    ].join(",");
    const cmd = [
      ...resolveLocalBin(rinRoot, "jscpd"),
      "--silent",
      "--reporters",
      "json",
      "--output",
      tmpDir,
      "--ignore",
      ignore,
      "packages",
      "plugins",
      "scripts",
    ];
    const res = runCommand(cmd, rinRoot);
    const reportPath = join(tmpDir, "jscpd-report.json");
    if (!existsSync(reportPath)) {
      const msg = res.stderr.trim() || `jscpd exited with code ${res.exitCode} without report`;
      console.warn(`[bench:health] jscpd unavailable: ${msg}`);
      return {
        available: false,
        error: msg.slice(0, 200),
        clones: 0,
        duplicatedLines: 0,
        totalLines: 0,
        percentage: 0,
        topClones: [],
      };
    }
    return parseJscpdJson(readFileSync(reportPath, "utf8"), rinRoot);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[bench:health] jscpd failed: ${msg}`);
    return {
      available: false,
      error: msg.slice(0, 200),
      clones: 0,
      duplicatedLines: 0,
      totalLines: 0,
      percentage: 0,
      topClones: [],
    };
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

export async function measureCodeHealth(
  rinRoot: string,
  opts?: { churnWindowDays?: number; skipTools?: boolean },
): Promise<CodeHealthReport> {
  const churnWindowDays = opts?.churnWindowDays ?? DEFAULT_CHURN_WINDOW_DAYS;
  const lsRes = runCommand(["git", "ls-files"], rinRoot);
  if (!lsRes.ok) {
    throw new Error(`git ls-files failed (exit ${lsRes.exitCode}): ${lsRes.stderr.trim()}`);
  }

  let srcFiles = 0;
  let srcLoc = 0;
  let testFiles = 0;
  let testLoc = 0;
  const srcMetrics: Array<{ file: string; loc: number; branches: number }> = [];

  for (const rawLine of lsRes.stdout.split("\n")) {
    const file = rawLine.trim().replace(/\\/g, "/");
    if (!file) continue;
    const kind = classifySourcePath(file);
    if (kind === "ignore") continue;
    const full = join(rinRoot, file);
    if (!existsSync(full)) continue;
    const content = readFileSync(full, "utf8");
    const loc = countLines(content);
    if (kind === "test") {
      testFiles += 1;
      testLoc += loc;
    } else {
      srcFiles += 1;
      srcLoc += loc;
      srcMetrics.push({ file, loc, branches: countBranches(content) });
    }
  }

  const summary: CodeHealthSummary = {
    srcFiles,
    srcLoc,
    testFiles,
    testLoc,
    testSrcRatio: srcLoc > 0 ? Math.round((testLoc / srcLoc) * 1000) / 1000 : 0,
    churnWindowDays,
  };

  const churnByFile = collectChurnMap(rinRoot, churnWindowDays);
  const hotspots = computeHotspots(srcMetrics, churnByFile, HOTSPOT_LIMIT);
  const subsystems = computeSubsystems(srcMetrics, churnByFile, SUBSYSTEM_LIMIT);
  const crossPluginPatterns = computeCrossPluginPatterns(srcMetrics, CROSS_PLUGIN_PATTERN_LIMIT);

  const knip: KnipSummary = opts?.skipTools
    ? {
        available: false,
        error: "skipped",
        totalIssues: 0,
        unusedFiles: 0,
        unusedExports: 0,
        unusedTypes: 0,
        unusedDeps: 0,
        unlistedDeps: 0,
        duplicates: 0,
        topFiles: [],
      }
    : runKnip(rinRoot);

  const jscpd: JscpdSummary = opts?.skipTools
    ? {
        available: false,
        error: "skipped",
        clones: 0,
        duplicatedLines: 0,
        totalLines: 0,
        percentage: 0,
        topClones: [],
      }
    : runJscpd(rinRoot);

  return {
    summary,
    hotspots,
    subsystems,
    crossPluginPatterns,
    knip,
    jscpd,
  };
}
