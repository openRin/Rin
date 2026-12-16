import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import {
  FEATURE_IDS,
  PLUGIN_ID_REGEX,
  type RinPluginManifest,
  RinPluginManifestSchema,
  v,
} from "@openrin/contracts";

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
    };

export interface PluginStylesConfig {
  themes: Record<string, string>;
  modules: Record<string, string>;
}

const BUILTIN_THEME_IDS = new Set(["classic"]);
const BUILTIN_MODULE_IDS = new Set<string>(FEATURE_IDS);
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

  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    offset += 512;

    if (header.every((b) => b === 0)) {
      break;
    }

    const name = readTarString(header, 0, 100);
    const size = readTarOctal(header, 124, 12);
    const typeFlag = String.fromCharCode(header[156] || 48);
    const prefix = readTarString(header, 345, 155);
    const fullRawName = paxPath ?? (prefix ? `${prefix}/${name}` : name);
    paxPath = null;

    const paddedSize = Math.ceil(size / 512) * 512;
    const content = tar.subarray(offset, offset + size);
    offset += paddedSize;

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

function buildEmptyPluginsTs(): string {
  return `// Auto-generated by scripts/fetch-plugins.ts. Do not edit manually.
import type { RinPluginHtmlContext, ThemeMetadata } from "@openrin/contracts/lite";
import type { ServerCommunityModule } from "@openrin/server";
import type { RinTheme } from "@openrin/theme-sdk";

export interface RuntimeCommunityModule extends ServerCommunityModule {
  navItem?: { label: string; path: string };
  headHtml?: (ctx: RinPluginHtmlContext) => string;
  bodyEndHtml?: (ctx: RinPluginHtmlContext) => string;
}

export const COMMUNITY_THEME_METADATA_LIST: readonly ThemeMetadata[] = [];

export async function loadCommunityTheme(_activeThemeId: string): Promise<RinTheme | null> {
  return null;
}

export const COMMUNITY_MODULES: readonly RuntimeCommunityModule[] = [];

export const FORCED_MODULE_IDS: readonly string[] = [];
`;
}

function buildEmptyAdminPluginsTs(): string {
  return `// Auto-generated by scripts/fetch-plugins.ts. Do not edit manually.
import type { RinAdminPlugin } from "../lib/admin-plugins.ts";

export const ADMIN_PLUGINS: readonly RinAdminPlugin[] = [];
`;
}

export interface SyncPluginsOptions {
  rawEnv: string;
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

  const baseSpecs = parsePluginSpecs(options.rawEnv).map((spec) => ({ spec, forced: false }));
  const forcedTokens = tokenizePluginInput(options.forcedRawEnv ?? "");
  const forcedModuleIds = new Set<string>();
  const combinedSpecs = [...baseSpecs];
  const seenRawSpecs = new Set(baseSpecs.map((item) => item.spec.raw));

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
      combinedSpecs.push({ spec, forced: true });
    }
  }

  if (combinedSpecs.length === 0) {
    await Promise.all([
      Bun.write(resolve(generatedDir, "plugins.ts"), buildEmptyPluginsTs()),
      Bun.write(resolve(adminGeneratedDir, "plugins.ts"), buildEmptyAdminPluginsTs()),
      Bun.write(
        resolve(generatedDir, "plugin-styles.json"),
        `${JSON.stringify({ themes: {}, modules: {} }, null, 2)}\n`,
      ),
    ]);
    return { themes: [], modules: [], forcedModules: [...forcedModuleIds] };
  }

  const fetchImpl = options.fetchFn ?? fetch;
  const seenThemeIds = new Set<string>();
  const seenModuleIds = new Set<string>();
  const themeEntries: Array<{
    manifest: RinPluginManifest;
    entryImport: string;
    metaImport: string;
    styleRel?: string;
  }> = [];
  const moduleEntries: Array<{
    manifest: RinPluginManifest;
    entryImport: string;
    adminImport?: string;
    styleRel?: string;
    forced: boolean;
  }> = [];

  for (let i = 0; i < combinedSpecs.length; i += 1) {
    const { spec, forced } = combinedSpecs[i]!;
    const destRoot = resolve(pluginsWorkDir, `plugin-${i}`);

    if (spec.kind === "local") {
      const srcDir = resolve(options.workspaceRoot, spec.path);
      if (!existsSync(srcDir)) {
        throw new Error(`Local plugin directory not found: "${spec.path}"`);
      }
      cpSync(srcDir, destRoot, { recursive: true });
    } else {
      const archiveUrl = `https://codeload.github.com/${spec.owner}/${spec.repo}/tar.gz/${encodeURIComponent(spec.ref)}`;
      const headers: Record<string, string> = { "User-Agent": "rin-plugin-fetcher" };
      if (options.githubToken?.trim()) {
        headers.Authorization = `Bearer ${options.githubToken.trim()}`;
      }
      const res = await fetchImpl(archiveUrl, { headers });
      if (!res.ok) {
        throw new Error(
          `Failed to download plugin "${spec.raw}" from ${archiveUrl} (HTTP ${res.status})`,
        );
      }
      const tarGzBytes = new Uint8Array(await res.arrayBuffer());
      await extractTarGz(tarGzBytes, destRoot);
    }

    const pluginRoot =
      spec.kind === "github" && spec.subpath ? resolve(destRoot, spec.subpath) : destRoot;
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

    const entryFile = resolve(pluginRoot, manifest.entry);
    if (!existsSync(entryFile)) {
      throw new Error(`Missing entry file "${manifest.entry}" in plugin "${manifest.id}"`);
    }

    let styleRel: string | undefined;
    if (manifest.styles) {
      const styleFile = resolve(pluginRoot, manifest.styles);
      if (!existsSync(styleFile)) {
        throw new Error(`Missing styles file "${manifest.styles}" in plugin "${manifest.id}"`);
      }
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

      const metaFile = manifest.meta ? resolve(pluginRoot, manifest.meta) : entryFile;
      if (!existsSync(metaFile)) {
        throw new Error(`Missing meta file "${manifest.meta}" in theme "${manifest.id}"`);
      }

      themeEntries.push({
        manifest,
        entryImport: toImportSpecifier(generatedDir, entryFile),
        metaImport: toImportSpecifier(generatedDir, metaFile),
        styleRel,
      });
    } else {
      if (BUILTIN_MODULE_IDS.has(manifest.id) || seenModuleIds.has(manifest.id)) {
        throw new Error(`Duplicate or reserved module id "${manifest.id}" in "${spec.raw}"`);
      }
      seenModuleIds.add(manifest.id);

      let adminImport: string | undefined;
      if (manifest.adminEntry) {
        const adminFile = resolve(pluginRoot, manifest.adminEntry);
        if (!existsSync(adminFile)) {
          throw new Error(
            `Missing adminEntry file "${manifest.adminEntry}" in plugin "${manifest.id}"`,
          );
        }
        adminImport = toImportSpecifier(adminGeneratedDir, adminFile);
      }

      const isLocked = forced || forcedModuleIds.has(manifest.id);
      if (isLocked) {
        forcedModuleIds.add(manifest.id);
      }

      moduleEntries.push({
        manifest,
        entryImport: toImportSpecifier(generatedDir, entryFile),
        adminImport,
        styleRel,
        forced: isLocked,
      });
    }
  }

  const lines: string[] = [
    "// Auto-generated by scripts/fetch-plugins.ts. Do not edit manually.",
    'import type { RinPluginHtmlContext, ThemeMetadata } from "@openrin/contracts/lite";',
    'import type { Router, ServerCommunityModule, ServerEnv } from "@openrin/server";',
    'import type { RinTheme } from "@openrin/theme-sdk";',
  ];

  themeEntries.forEach((item, idx) => {
    lines.push(`import themeMeta${idx} from ${JSON.stringify(item.metaImport)};`);
  });
  moduleEntries.forEach((item, idx) => {
    lines.push(`import modPlugin${idx} from ${JSON.stringify(item.entryImport)};`);
  });

  lines.push("");
  lines.push("export interface RuntimeCommunityModule extends ServerCommunityModule {");
  lines.push("  navItem?: { label: string; path: string };");
  lines.push("  headHtml?: (ctx: RinPluginHtmlContext) => string;");
  lines.push("  bodyEndHtml?: (ctx: RinPluginHtmlContext) => string;");
  lines.push("}");
  lines.push("");

  lines.push(
    `export const COMMUNITY_THEME_METADATA_LIST: readonly ThemeMetadata[] = [${themeEntries
      .map(
        (_item, idx) =>
          `((themeMeta${idx} as { themeMeta?: ThemeMetadata; default?: ThemeMetadata }).themeMeta ?? (themeMeta${idx} as { default?: ThemeMetadata }).default ?? (themeMeta${idx} as ThemeMetadata))`,
      )
      .join(", ")}].map((meta, i) => ({ ...meta, id: [${themeEntries
      .map((item) => JSON.stringify(item.manifest.id))
      .join(", ")}][i]! }));`,
  );
  lines.push("");

  lines.push(
    "export async function loadCommunityTheme(activeThemeId: string): Promise<RinTheme | null> {",
  );
  lines.push("  switch (activeThemeId) {");
  for (const item of themeEntries) {
    lines.push(`    case ${JSON.stringify(item.manifest.id)}:`);
    lines.push(
      `      return (await import(${JSON.stringify(item.entryImport)})).default as RinTheme;`,
    );
  }
  lines.push("    default:");
  lines.push("      return null;");
  lines.push("  }");
  lines.push("}");
  lines.push("");

  const runtimeModuleExprs = moduleEntries.map(
    (item, idx) => `{
  manifest: {
    id: ${JSON.stringify(item.manifest.id)},
    name: modPlugin${idx}.name || ${JSON.stringify(item.manifest.name)},
    description: modPlugin${idx}.description ?? ${JSON.stringify(item.manifest.description)},
    version: modPlugin${idx}.version ?? ${JSON.stringify(item.manifest.version)},
    defaultEnabled: ${item.forced ? "true" : `modPlugin${idx}.defaultEnabled ?? ${JSON.stringify(item.manifest.defaultEnabled)}`},
    slots: modPlugin${idx}.navItem ? ["nav:primary"] : [],
    navPath: modPlugin${idx}.navItem?.path,
    community: true,
    locked: ${item.forced ? "true" : "false"},
  },
  navItem: modPlugin${idx}.navItem,
  headHtml: modPlugin${idx}.headHtml,
  bodyEndHtml: modPlugin${idx}.bodyEndHtml,
  apiMiddleware: modPlugin${idx}.apiMiddleware,
  onBootstrap: modPlugin${idx}.onBootstrap,
  onScheduled: modPlugin${idx}.onScheduled,
  createApiRoutes: modPlugin${idx}.createApiRoutes
    ? () => modPlugin${idx}.createApiRoutes!() as Router<ServerEnv>
    : undefined,
}`,
  );

  lines.push(
    `export const COMMUNITY_MODULES: readonly RuntimeCommunityModule[] = [${runtimeModuleExprs.join(", ")}];`,
  );
  lines.push("");
  lines.push(
    `export const FORCED_MODULE_IDS: readonly string[] = ${JSON.stringify([...forcedModuleIds])};`,
  );
  lines.push("");

  const adminModules = moduleEntries.filter((item) => Boolean(item.adminImport));
  const adminLines: string[] = [
    "// Auto-generated by scripts/fetch-plugins.ts. Do not edit manually.",
    'import type { RinAdminPlugin } from "../lib/admin-plugins.ts";',
  ];
  adminModules.forEach((item, idx) => {
    adminLines.push(`import adminPlugin${idx} from ${JSON.stringify(item.adminImport!)};`);
  });
  adminLines.push("");
  adminLines.push(
    `export const ADMIN_PLUGINS: readonly RinAdminPlugin[] = [${adminModules
      .map((_item, idx) => `adminPlugin${idx}`)
      .join(", ")}];`,
  );
  adminLines.push("");

  const stylesConfig: PluginStylesConfig = {
    themes: Object.fromEntries(
      themeEntries.filter((e) => e.styleRel).map((e) => [e.manifest.id, e.styleRel!]),
    ),
    modules: Object.fromEntries(
      moduleEntries.filter((e) => e.styleRel).map((e) => [e.manifest.id, e.styleRel!]),
    ),
  };

  await Promise.all([
    Bun.write(resolve(generatedDir, "plugins.ts"), lines.join("\n")),
    Bun.write(resolve(adminGeneratedDir, "plugins.ts"), adminLines.join("\n")),
    Bun.write(
      resolve(generatedDir, "plugin-styles.json"),
      `${JSON.stringify(stylesConfig, null, 2)}\n`,
    ),
  ]);

  return {
    themes: themeEntries.map((e) => e.manifest.id),
    modules: moduleEntries.map((e) => e.manifest.id),
    forcedModules: [...forcedModuleIds],
  };
}
