import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { renderHtmlDocument } from "@openrin/theme-sdk";
import { normalizeBase, normalizeRoutePath, routeToHref, routeToOutputFile } from "./paths.ts";
import { compileLessFiles } from "./styles.ts";
import type { BuildReport, StaticSiteConfig } from "./types.ts";

export function defineStaticSite(config: StaticSiteConfig): StaticSiteConfig {
  return config;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function buildSitemapXml(
  siteUrl: string,
  base: string,
  routePaths: string[],
  cleanUrls: boolean,
): string {
  const origin = siteUrl.replace(/\/+$/, "");
  const urls = routePaths
    .filter((p) => p !== "/404" && p !== "/404.html")
    .map(
      (p) => `  <url><loc>${escapeXml(`${origin}${routeToHref(base, p, cleanUrls)}`)}</loc></url>`,
    )
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}

export async function buildStaticSite(
  config: StaticSiteConfig,
  opts: { isDev?: boolean } = {},
): Promise<BuildReport> {
  const startedAt = performance.now();
  const outDir = resolve(config.outDir);
  const base = normalizeBase(config.base);
  const cleanUrls = config.cleanUrls ?? true;
  const isDev = opts.isDev ?? false;

  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  if (config.publicDir && existsSync(config.publicDir)) {
    cpSync(config.publicDir, outDir, { recursive: true });
  }

  const styles = await compileLessFiles(config.styles ?? [], {
    base,
    minify: config.minifyCss ?? !isDev,
  });

  let assetCount = 0;
  for (const style of styles) {
    const dest = resolve(outDir, style.path);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, style.css, "utf8");
    assetCount += 1;
  }

  const extraFiles =
    typeof config.extraFiles === "function" ? await config.extraFiles() : (config.extraFiles ?? []);
  for (const file of extraFiles) {
    const cleanRel = file.path.replace(/^\/+/, "");
    const dest = resolve(outDir, cleanRel);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, file.content);
    assetCount += 1;
  }

  const routes = typeof config.routes === "function" ? await config.routes() : config.routes;
  const renderedRoutes: string[] = [];

  for (const route of routes) {
    const normRoute = normalizeRoutePath(route.path);
    const outFile = routeToOutputFile(outDir, normRoute, cleanUrls);
    mkdirSync(dirname(outFile), { recursive: true });

    const rendered = route.render({
      route: normRoute,
      base,
      styles,
      isDev,
    });
    const html = typeof rendered === "string" ? rendered : renderHtmlDocument(rendered);
    writeFileSync(outFile, html, "utf8");
    renderedRoutes.push(normRoute);
  }

  if (config.siteUrl) {
    const xml = buildSitemapXml(config.siteUrl, base, renderedRoutes, cleanUrls);
    writeFileSync(resolve(outDir, "sitemap.xml"), xml, "utf8");
    assetCount += 1;
  }

  return {
    outDir,
    base,
    pageCount: renderedRoutes.length,
    assetCount,
    durationMs: Math.round(performance.now() - startedAt),
    styles,
  };
}
