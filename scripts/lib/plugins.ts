import { cpSync, existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { PLUGIN_ID_REGEX, RinPluginManifestSchema, v } from "@openrin/contracts";
import {
  type PluginCodegenEntry,
  type ThemeCodegenEntry,
  writeGeneratedPluginFiles,
} from "./plugins-codegen.ts";

export const DEFAULT_BUILTIN_PLUGINS = [
  "admin-console",
  "auth",
  "turnstile",
  "oauth-github",
  "entries",
  "media",
  "renderer-jsx",
  "themes",
  "tags",
  "comments",
  "search",
  "moments",
  "friends",
  "analytics",
  "analytics-insights",
  "ai-summary",
  "importer",
  "notifications",
  "modules",
  "mcp",
] as const;

export const OPTIONAL_BUILTIN_PLUGINS = [
  "db-migrator",
  "monitors",
  "incidents",
  "status-page",
  "theme-status",
] as const;

export const PLUGIN_PROFILES = {
  blog: DEFAULT_BUILTIN_PLUGINS,
  status: [
    "admin-console",
    "auth",
    "modules",
    "renderer-jsx",
    "themes",
    "theme-status",
    "notifications",
    "mcp",
    "monitors",
    "incidents",
    "status-page",
  ],
} as const satisfies Record<string, readonly string[]>;

export type PluginProfileName = keyof typeof PLUGIN_PROFILES;

export type PluginSpec =
  | {
      kind: "github";
      raw: string;
      owner: string;
      repo: string;
      ref: string;
      subpath?: string;
    }
  | {
      kind: "local";
      raw: string;
      path: string;
    }
  | {
      kind: "workspace";
      raw: string;
      path: string;
    };

export interface PluginStylesConfig {
  themes: Record<string, string>;
  modules: Record<string, string>;
}

const BUILTIN_THEME_IDS = new Set(["classic"]);
const GITHUB_SEGMENT_RE = /^[a-zA-Z0-9._-]+$/;

function validateGitHubSegment(value: string, label: string, raw: string): string {
  if (!value || value === "." || value === ".." || !GITHUB_SEGMENT_RE.test(value)) {
    throw new Error(`Invalid GitHub ${label} in plugin spec: "${raw}"`);
  }
  return value;
}

function normalizeSubpath(rawSubpath: string, raw: string): string | undefined {
  const cleaned = rawSubpath.replace(/^\/+|\/+$/g, "");
  if (!cleaned) return undefined;
  const parts = cleaned.split("/");
  if (parts.some((p) => !p || p === "." || p === "..")) {
    throw new Error(`Invalid subpath in plugin spec: "${raw}"`);
  }
  return cleaned;
}

export function parsePluginSpec(token: string): PluginSpec {
  const raw = token.trim();
  if (!raw) {
    throw new Error("Empty plugin spec");
  }

  if (raw.startsWith("builtin:")) {
    const id = raw.slice("builtin:".length).trim();
    if (!id || !PLUGIN_ID_REGEX.test(id)) {
      throw new Error(`Invalid built-in plugin id in spec: "${raw}"`);
    }
    return { kind: "workspace", raw, path: `plugins/${id}` };
  }

  if (raw.startsWith("local:") || raw.startsWith("file:")) {
    const path = raw.slice(raw.indexOf(":") + 1).trim();
    if (!path) {
      throw new Error(`Missing local path in plugin spec: "${raw}"`);
    }
    return { kind: "local", raw, path };
  }

  let normalized = raw;
  if (normalized.startsWith("https://github.com/")) {
    normalized = normalized.slice("https://github.com/".length);
  } else if (normalized.startsWith("http://github.com/")) {
    normalized = normalized.slice("http://github.com/".length);
  } else if (normalized.includes("://")) {
    throw new Error(`Only GitHub URLs or local: paths are supported: "${raw}"`);
  }

  let ref = "HEAD";
  const hashIdx = normalized.indexOf("#");
  if (hashIdx !== -1) {
    ref = normalized.slice(hashIdx + 1).trim() || "HEAD";
    normalized = normalized.slice(0, hashIdx);
  } else {
    const atIdx = normalized.indexOf("@");
    if (atIdx !== -1) {
      ref = normalized.slice(atIdx + 1).trim() || "HEAD";
      normalized = normalized.slice(0, atIdx);
    }
  }

  const parts = normalized.split("/").filter(Boolean);
  if (parts.length < 2) {
    throw new Error(`Invalid GitHub plugin spec (expected owner/repo#ref): "${raw}"`);
  }

  const owner = validateGitHubSegment(parts[0]!, "owner", raw);
  const rawRepo = parts[1]!.endsWith(".git") ? parts[1]!.slice(0, -4) : parts[1]!;
  const repo = validateGitHubSegment(rawRepo, "repo", raw);
  let subpath: string | undefined;

  if (parts.length >= 4 && (parts[2] === "tree" || parts[2] === "commit")) {
    if (ref === "HEAD") {
      ref = parts[3]!;
    }
    subpath = normalizeSubpath(parts.slice(4).join("/"), raw);
  } else if (parts.length > 2) {
    subpath = normalizeSubpath(parts.slice(2).join("/"), raw);
  }

  return { kind: "github", raw, owner, repo, ref, subpath };
}

export function parsePluginSpecs(rawEnv: string): PluginSpec[] {
  const tokens = rawEnv
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"))
    .flatMap((line) => line.split(/[,;\s]+/))
    .map((item) => item.trim())
    .filter(Boolean);
  return tokens.map(parsePluginSpec);
}

function readTarString(buf: Uint8Array, start: number, len: number): string {
  let end = start;
  const max = start + len;
  while (end < max && buf[end] !== 0) {
    end += 1;
  }
  return new TextDecoder().decode(buf.subarray(start, end));
}

function readTarOctal(buf: Uint8Array, start: number, len: number): number {
  const text = readTarString(buf, start, len).trim();
  if (!text) return 0;
  return Number.parseInt(text, 8) || 0;
}

function sanitizeExtractedPath(rawName: string): string | null {
  const normalized = rawName.replaceAll("\\", "/").replace(/^\.\//, "");
  const rawSegments = normalized.split("/");
  if (rawSegments.some((seg) => seg === "..")) {
    throw new Error(`Unsafe tar entry path: "${rawName}"`);
  }
  const slashIdx = normalized.indexOf("/");
  if (slashIdx === -1) return null;
  const inner = normalized.slice(slashIdx + 1).replace(/^\/+|\/+$/g, "");
  if (!inner) return null;
  const segments = inner.split("/");
  if (segments.some((seg) => !seg || seg === "." || seg === "..")) {
    throw new Error(`Unsafe tar entry path: "${rawName}"`);
  }
  return segments.join("/");
}

export async function extractTarGz(tarGzBytes: Uint8Array, destDir: string): Promise<void> {
  const tar = Bun.gunzipSync(tarGzBytes);
  mkdirSync(destDir, { recursive: true });

  let offset = 0;
  let paxPath: string | null = null;
  let gnuLongName: string | null = null;

  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    offset += 512;

    if (header.every((b) => b === 0)) {
      break;
    }

    const name = readTarString(header, 0, 100);
    const size = readTarOctal(header, 124, 12);
    if (offset + size > tar.length) {
      throw new Error("Truncated tar archive entry");
    }
    const typeFlag = String.fromCharCode(header[156] || 48);
    const prefix = readTarString(header, 345, 155);
    const fullRawName = paxPath ?? gnuLongName ?? (prefix ? `${prefix}/${name}` : name);
    paxPath = null;
    gnuLongName = null;

    const paddedSize = Math.ceil(size / 512) * 512;
    const content = tar.subarray(offset, offset + size);
    offset += paddedSize;

    if (typeFlag === "L") {
      gnuLongName = new TextDecoder().decode(content).replace(/\0+$/, "");
      continue;
    }

    if (typeFlag === "x" || typeFlag === "g") {
      const paxText = new TextDecoder().decode(content);
      for (const line of paxText.split("\n")) {
        const eq = line.indexOf("=");
        if (eq !== -1 && line.slice(0, eq).endsWith(" path")) {
          paxPath = line.slice(eq + 1);
          break;
        }
      }
      continue;
    }

    if (typeFlag === "5" || fullRawName.endsWith("/")) {
      const relDir = sanitizeExtractedPath(fullRawName);
      if (relDir) {
        mkdirSync(resolve(destDir, relDir), { recursive: true });
      }
      continue;
    }

    if (typeFlag !== "0") {
      continue;
    }

    const relFile = sanitizeExtractedPath(fullRawName);
    if (!relFile) continue;

    const targetPath = resolve(destDir, relFile);
    mkdirSync(dirname(targetPath), { recursive: true });
    await Bun.write(targetPath, content);
  }
}

function toImportSpecifier(fromDir: string, targetFile: string): string {
  const rel = relative(fromDir, targetFile).replaceAll("\\", "/");
  return rel.startsWith(".") ? rel : `./${rel}`;
}

function toPosixRelative(fromDir: string, targetFile: string): string {
  return relative(fromDir, targetFile).replaceAll("\\", "/");
}

function resolveOptionalPluginFile(
  pluginRoot: string,
  relPath: string | undefined,
  fieldLabel: string,
  pluginId: string,
): string | undefined {
  if (!relPath) return undefined;
  const resolved = resolve(pluginRoot, relPath);
  if (!existsSync(resolved) || !statSync(resolved).isFile()) {
    throw new Error(`Missing ${fieldLabel} file "${relPath}" in plugin "${pluginId}"`);
  }
  return resolved;
}

export interface SyncPluginsOptions {
  rawEnv: string;
  builtinRawEnv?: string;
  profile?: string;
  forcedRawEnv?: string;
  workspaceRoot: string;
  githubToken?: string;
  fetchFn?: typeof fetch;
}

function tokenizePluginInput(rawEnv: string): string[] {
  return rawEnv
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"))
    .flatMap((line) => line.split(/[,;\s]+/))
    .map((item) => item.trim())
    .filter(Boolean);
}

export async function syncPlugins(options: SyncPluginsOptions): Promise<{
  themes: string[];
  modules: string[];
  forcedModules: string[];
}> {
  const webDir = resolve(options.workspaceRoot, "apps/web");
  const generatedDir = resolve(webDir, "src/generated");
  const adminGeneratedDir = resolve(options.workspaceRoot, "apps/admin/src/generated");
  const generatedStylesDir = resolve(generatedDir, "styles");
  const pluginsWorkDir = resolve(options.workspaceRoot, ".rin-plugins");

  mkdirSync(generatedDir, { recursive: true });
  mkdirSync(adminGeneratedDir, { recursive: true });
  rmSync(generatedStylesDir, { recursive: true, force: true });
  rmSync(pluginsWorkDir, { recursive: true, force: true });

  const builtinSpecs: Array<{ spec: PluginSpec; forced: boolean; community: boolean }> = [];
  if (options.builtinRawEnv !== undefined) {
    for (const token of tokenizePluginInput(options.builtinRawEnv)) {
      if (PLUGIN_ID_REGEX.test(token)) {
        builtinSpecs.push({
          spec: { kind: "workspace", raw: token, path: `plugins/${token}` },
          forced: false,
          community: false,
        });
      } else {
        builtinSpecs.push({ spec: parsePluginSpec(token), forced: false, community: false });
      }
    }
  } else if (existsSync(resolve(options.workspaceRoot, "plugins"))) {
    const profileKey = options.profile?.trim() || "blog";
    if (!(profileKey in PLUGIN_PROFILES)) {
      throw new Error(
        `Unknown RIN_PROFILE "${profileKey}". Expected one of: ${Object.keys(PLUGIN_PROFILES).join(", ")}`,
      );
    }
    const profilePlugins = PLUGIN_PROFILES[profileKey as PluginProfileName];
    for (const id of profilePlugins) {
      builtinSpecs.push({
        spec: { kind: "workspace", raw: id, path: `plugins/${id}` },
        forced: false,
        community: false,
      });
    }
  }

  const builtinPaths = new Set(builtinSpecs.map((item) => item.spec.path));
  const baseSpecs = parsePluginSpecs(options.rawEnv)
    .filter((spec) => spec.kind !== "workspace" || !builtinPaths.has(spec.path))
    .map((spec) => ({
      spec,
      forced: false,
      community: true,
    }));
  const forcedTokens = tokenizePluginInput(options.forcedRawEnv ?? "");
  const forcedModuleIds = new Set<string>();
  const combinedSpecs = [...builtinSpecs, ...baseSpecs];
  const seenRawSpecs = new Set(combinedSpecs.map((item) => item.spec.raw));

  for (const token of forcedTokens) {
    if (PLUGIN_ID_REGEX.test(token)) {
      forcedModuleIds.add(token);
      continue;
    }
    const spec = parsePluginSpec(token);
    const existing = combinedSpecs.find((item) => item.spec.raw === spec.raw);
    if (existing) {
      existing.forced = true;
    } else if (!seenRawSpecs.has(spec.raw)) {
      seenRawSpecs.add(spec.raw);
      combinedSpecs.push({ spec, forced: true, community: true });
    }
  }

  if (combinedSpecs.length === 0) {
    await writeGeneratedPluginFiles(options.workspaceRoot, [], [], [...forcedModuleIds]);
    return { themes: [], modules: [], forcedModules: [...forcedModuleIds] };
  }

  const fetchImpl = options.fetchFn ?? fetch;
  const seenThemeIds = new Set<string>();
  const seenModuleIds = new Set<string>();
  const themeEntries: ThemeCodegenEntry[] = [];
  const pluginEntries: PluginCodegenEntry[] = [];

  const resolvedRoots = await Promise.all(
    combinedSpecs.map(async ({ spec }, i) => {
      const destRoot = resolve(pluginsWorkDir, `plugin-${i}`);
      if (spec.kind === "workspace") {
        const srcDir = resolve(options.workspaceRoot, spec.path);
        if (!existsSync(srcDir)) {
          throw new Error(`Built-in workspace plugin directory not found: "${spec.path}"`);
        }
        return srcDir;
      }
      if (spec.kind === "local") {
        const srcDir = resolve(options.workspaceRoot, spec.path);
        if (!existsSync(srcDir)) {
          throw new Error(`Local plugin directory not found: "${spec.path}"`);
        }
        cpSync(srcDir, destRoot, {
          recursive: true,
          filter: (src) => {
            const rel = relative(srcDir, src);
            return !rel || !/(?:^|[\\/])(?:node_modules|\.git|dist)(?:[\\/]|$)/.test(rel);
          },
        });
        return destRoot;
      }
      const archiveUrl = `https://codeload.github.com/${spec.owner}/${spec.repo}/tar.gz/${encodeURIComponent(spec.ref)}`;
      const headers: Record<string, string> = { "User-Agent": "rin-plugin-fetcher" };
      if (options.githubToken?.trim()) {
        headers.Authorization = `Bearer ${options.githubToken.trim()}`;
      }
      const res = await fetchImpl(archiveUrl, { headers });
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        throw new Error(
          `Failed to download plugin "${spec.raw}" from ${archiveUrl} (HTTP ${res.status})`,
        );
      }
      const tarGzBytes = new Uint8Array(await res.arrayBuffer());
      await extractTarGz(tarGzBytes, destRoot);
      return spec.subpath ? resolve(destRoot, spec.subpath) : destRoot;
    }),
  );

  for (let i = 0; i < combinedSpecs.length; i += 1) {
    const { spec, forced, community } = combinedSpecs[i]!;
    const pluginRoot = resolvedRoots[i]!;
    const manifestPath = resolve(pluginRoot, "rin-plugin.json");
    if (!existsSync(manifestPath)) {
      throw new Error(`Missing rin-plugin.json in plugin "${spec.raw}"`);
    }

    const rawManifest = await Bun.file(manifestPath).json();
    const parsed = v.safeParse(RinPluginManifestSchema, rawManifest);
    if (!parsed.success) {
      const issues = parsed.issues.map((issue) => issue.message).join("; ");
      throw new Error(`Invalid rin-plugin.json in "${spec.raw}": ${issues}`);
    }
    const manifest = parsed.output;

    let styleRel: string | undefined;
    if (manifest.styles) {
      const styleFile = resolveOptionalPluginFile(
        pluginRoot,
        manifest.styles,
        "styles",
        manifest.id,
      )!;
      mkdirSync(generatedStylesDir, { recursive: true });
      const ext = styleFile.endsWith(".css") ? ".css" : ".less";
      const prefix = manifest.kind === "theme" ? "theme" : "plugin";
      const wrapperName = `${prefix}-${manifest.id}${ext}`;
      const wrapperFile = resolve(generatedStylesDir, wrapperName);
      const importPath = toImportSpecifier(generatedStylesDir, styleFile);
      await Bun.write(wrapperFile, `@import ${JSON.stringify(importPath)};\n`);
      styleRel = toPosixRelative(webDir, wrapperFile);
    }

    if (manifest.kind === "theme") {
      if (BUILTIN_THEME_IDS.has(manifest.id) || seenThemeIds.has(manifest.id)) {
        throw new Error(`Duplicate or reserved theme id "${manifest.id}" in "${spec.raw}"`);
      }
      seenThemeIds.add(manifest.id);

      const entryFile = resolveOptionalPluginFile(pluginRoot, manifest.entry, "entry", manifest.id);
      if (!entryFile) {
        throw new Error(`Theme "${manifest.id}" must declare "entry" in rin-plugin.json`);
      }
      const metaFile =
        resolveOptionalPluginFile(pluginRoot, manifest.meta, "meta", manifest.id) ?? entryFile;

      themeEntries.push({
        manifest,
        entryImport: toImportSpecifier(generatedDir, entryFile),
        metaImport: toImportSpecifier(generatedDir, metaFile),
        styleRel,
      });
    } else {
      if (seenModuleIds.has(manifest.id)) {
        throw new Error(`Duplicate plugin id "${manifest.id}" in "${spec.raw}"`);
      }
      seenModuleIds.add(manifest.id);

      const serverFile = resolveOptionalPluginFile(
        pluginRoot,
        manifest.server,
        "server",
        manifest.id,
      );
      const ssrFile = resolveOptionalPluginFile(pluginRoot, manifest.ssr, "ssr", manifest.id);
      const adminFile = resolveOptionalPluginFile(pluginRoot, manifest.admin, "admin", manifest.id);
      const configSchemaFile = resolveOptionalPluginFile(
        pluginRoot,
        manifest.configSchema,
        "configSchema",
        manifest.id,
      );
      const migrationsFile = resolveOptionalPluginFile(
        pluginRoot,
        manifest.migrations,
        "migrations",
        manifest.id,
      );

      if (!serverFile && !ssrFile && !adminFile) {
        throw new Error(
          `Plugin "${manifest.id}" must declare at least one of "server", "ssr", or "admin"`,
        );
      }

      const islandImports: PluginCodegenEntry["islandImports"] = [];
      for (const [islandName, relPath] of Object.entries(manifest.islands ?? {})) {
        const islandFile = resolveOptionalPluginFile(
          pluginRoot,
          relPath,
          `islands.${islandName}`,
          manifest.id,
        )!;
        islandImports.push({
          name: islandName,
          clientImport: toImportSpecifier(generatedDir, islandFile),
          webRel: toPosixRelative(webDir, islandFile),
        });
      }

      const isLocked = forced || Boolean(manifest.locked) || forcedModuleIds.has(manifest.id);
      if (isLocked) {
        forcedModuleIds.add(manifest.id);
      }

      pluginEntries.push({
        manifest,
        serverImport: serverFile ? toImportSpecifier(generatedDir, serverFile) : undefined,
        ssrImport: ssrFile ? toImportSpecifier(generatedDir, ssrFile) : undefined,
        adminImport: adminFile ? toImportSpecifier(adminGeneratedDir, adminFile) : undefined,
        configSchemaImport: configSchemaFile
          ? toImportSpecifier(generatedDir, configSchemaFile)
          : undefined,
        migrationsImport: migrationsFile
          ? toImportSpecifier(generatedDir, migrationsFile)
          : undefined,
        islandImports,
        styleRel,
        forced: isLocked,
        community,
      });
    }
  }

  const includeClassicTheme = !(
    (options.profile?.trim() || "blog") === "status" && themeEntries.length > 0
  );
  await writeGeneratedPluginFiles(
    options.workspaceRoot,
    themeEntries,
    pluginEntries,
    [...forcedModuleIds],
    includeClassicTheme,
  );

  return {
    themes: themeEntries.map((e) => e.manifest.id),
    modules: pluginEntries.map((e) => e.manifest.id),
    forcedModules: [...forcedModuleIds],
  };
}
