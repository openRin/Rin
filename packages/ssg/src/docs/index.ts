import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeBase, withBase } from "../paths.ts";
import type { ExtraFile, StaticRoute, StaticSiteConfig } from "../types.ts";
import { buildDocsClientAsset } from "./client.ts";
import { loadAllLocaleBundles, resolveLocaleOptions, resolveVersionOptions } from "./discovery.ts";
import type { DocsSiteConfig } from "./types.ts";
import {
  renderDocRoute,
  renderLandingRoute,
  renderNotFoundRoute,
} from "./views/renderDocsPage.tsx";

const DOCS_LESS_PATH = resolve(dirname(fileURLToPath(import.meta.url)), "styles/docs.less");

export type {
  DocsLandingAction,
  DocsLandingConfig,
  DocsLandingFeature,
  DocsLocaleConfig,
  DocsNavItem,
  DocsSearchEntry,
  DocsSidebarGroup,
  DocsSidebarItem,
  DocsSiteConfig,
  DocsVersionConfig,
} from "./types.ts";

export function createDocsSite(config: DocsSiteConfig): StaticSiteConfig {
  const base = normalizeBase(config.base);
  const clientAsset = buildDocsClientAsset(base);

  let cachedBundlesPromise: ReturnType<typeof loadAllLocaleBundles> | null = null;
  const getBundles = () => {
    if (!cachedBundlesPromise) {
      cachedBundlesPromise = loadAllLocaleBundles(config, base);
    }
    return cachedBundlesPromise;
  };

  const iconHref = config.icon ? withBase(base, config.icon) : undefined;
  const logoHref = config.logo ? withBase(base, config.logo) : iconHref;

  return {
    outDir: config.outDir,
    base,
    siteUrl: config.siteUrl,
    publicDir: config.publicDir,
    styles: [DOCS_LESS_PATH, ...(config.styles ?? [])],
    markdown: config.markdown,
    cleanUrls: true,
    extraFiles: async (): Promise<ExtraFile[]> => {
      const bundles = await getBundles();
      return [
        { path: clientAsset.path, content: clientAsset.content },
        ...bundles.map((b) => ({ path: b.searchAssetPath, content: b.searchJson })),
      ];
    },
    routes: async (): Promise<StaticRoute[]> => {
      const bundles = await getBundles();
      const routes: StaticRoute[] = [];
      const defaultBundle =
        bundles.find(
          (b) => b.version.id === config.defaultVersion && b.locale.id === config.defaultLocale,
        ) ?? bundles[0];

      for (const bundle of bundles) {
        const isZh = bundle.locale.id.startsWith("zh");
        const siteTitle = bundle.locale.title ?? config.title;
        const siteDesc = bundle.locale.description ?? config.description ?? siteTitle;
        const outlineTitle = bundle.locale.outlineTitle ?? (isZh ? "本页大纲" : "ON THIS PAGE");
        const footerText = config.footer?.[bundle.locale.id];
        const latestSameLocale =
          bundles.find(
            (b) => b.version.id === config.defaultVersion && b.locale.id === bundle.locale.id,
          ) ?? defaultBundle;
        const legacyNotice = bundle.version.isLegacy
          ? (bundle.version.legacyNotice?.[bundle.locale.id] ??
            (isZh
              ? `你正在查看历史版本 ${bundle.version.id} 文档。`
              : `You are viewing legacy ${bundle.version.id} documentation.`))
          : undefined;

        const hasRootMarkdown = bundle.pages.some((p) => p.routePath === bundle.homeRoute);
        if (bundle.version.landing && bundle.locale.landing) {
          const landing = bundle.locale.landing;
          routes.push({
            path: bundle.homeRoute,
            render: (ctx) =>
              renderLandingRoute({
                ctx,
                title: siteTitle,
                siteTitle,
                description: siteDesc,
                lang: bundle.locale.id,
                iconHref,
                logoHref,
                homeHref: bundle.homeHref,
                clientScriptHref: clientAsset.href,
                searchIndexHref: bundle.searchAssetHref,
                nav: bundle.locale.nav ?? [],
                versions: resolveVersionOptions(bundles, bundle, "", ctx.base),
                locales: resolveLocaleOptions(bundles, bundle, ""),
                githubUrl: config.githubUrl,
                isZh,
                landing,
                footerText,
              }),
          });
        }

        for (const page of bundle.pages) {
          if (
            page.routePath === bundle.homeRoute &&
            bundle.version.landing &&
            bundle.locale.landing
          ) {
            continue;
          }
          if (page.routePath === bundle.homeRoute && !page.doc.compiled.plainText.trim()) {
            continue;
          }

          routes.push({
            path: page.routePath,
            render: (ctx) =>
              renderDocRoute({
                ctx,
                title: `${page.doc.title} · ${siteTitle}`,
                siteTitle,
                description: page.doc.description || siteDesc,
                lang: bundle.locale.id,
                iconHref,
                logoHref,
                homeHref: bundle.homeHref,
                clientScriptHref: clientAsset.href,
                searchIndexHref: bundle.searchAssetHref,
                nav: bundle.locale.nav ?? [],
                versions: resolveVersionOptions(bundles, bundle, page.slug, ctx.base),
                locales: resolveLocaleOptions(bundles, bundle, page.slug),
                githubUrl: config.githubUrl,
                isZh,
                page,
                sidebar: bundle.sidebar,
                outlineTitle,
                legacyNotice,
                latestHomeHref: latestSameLocale?.homeHref,
                footerText,
              }),
          });
        }

        const rootPage = bundle.pages.find((p) => p.routePath === bundle.homeRoute);
        if (
          !bundle.version.landing &&
          (!hasRootMarkdown || !rootPage?.doc.compiled.plainText.trim())
        ) {
          const fallbackPage = bundle.pages.find((p) => p.slug === "guide") ?? bundle.pages[0];
          if (fallbackPage) {
            routes.push({
              path: bundle.homeRoute,
              render: (ctx) =>
                renderDocRoute({
                  ctx,
                  title: `${fallbackPage.doc.title} · ${siteTitle}`,
                  siteTitle,
                  description: fallbackPage.doc.description || siteDesc,
                  lang: bundle.locale.id,
                  iconHref,
                  logoHref,
                  homeHref: bundle.homeHref,
                  clientScriptHref: clientAsset.href,
                  searchIndexHref: bundle.searchAssetHref,
                  nav: bundle.locale.nav ?? [],
                  versions: resolveVersionOptions(bundles, bundle, fallbackPage.slug, ctx.base),
                  locales: resolveLocaleOptions(bundles, bundle, fallbackPage.slug),
                  githubUrl: config.githubUrl,
                  isZh,
                  page: fallbackPage,
                  sidebar: bundle.sidebar,
                  outlineTitle,
                  legacyNotice,
                  latestHomeHref: latestSameLocale?.homeHref,
                  footerText,
                }),
            });
          }
        }
      }

      if (defaultBundle) {
        const isZh = defaultBundle.locale.id.startsWith("zh");
        const siteTitle = defaultBundle.locale.title ?? config.title;
        routes.push({
          path: "/404",
          render: (ctx) =>
            renderNotFoundRoute({
              ctx,
              title: `404 · ${siteTitle}`,
              siteTitle,
              description: config.description ?? siteTitle,
              lang: defaultBundle.locale.id,
              iconHref,
              logoHref,
              homeHref: defaultBundle.homeHref,
              clientScriptHref: clientAsset.href,
              searchIndexHref: defaultBundle.searchAssetHref,
              nav: defaultBundle.locale.nav ?? [],
              versions: resolveVersionOptions(bundles, defaultBundle, "", ctx.base),
              locales: resolveLocaleOptions(bundles, defaultBundle, ""),
              githubUrl: config.githubUrl,
              isZh,
            }),
        });
      }

      return routes;
    },
  };
}
