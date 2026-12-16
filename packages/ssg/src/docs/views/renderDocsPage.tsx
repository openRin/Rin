/** @jsxImportSource @openrin/theme-sdk */
import { renderHtmlDocument } from "@openrin/theme-sdk";
import type { RenderContext } from "../../types.ts";
import type {
  DocsLandingConfig,
  DocsNavItem,
  ResolvedDocPage,
  ResolvedSidebarGroup,
  SwitchOption,
} from "../types.ts";
import { DocPage } from "./DocPage.tsx";
import { DocumentShell } from "./DocumentShell.tsx";
import { Header } from "./Header.tsx";
import { LandingPage } from "./LandingPage.tsx";
import { NotFoundPage } from "./NotFoundPage.tsx";

export interface DocsShellRenderInput {
  ctx: RenderContext;
  title: string;
  description: string;
  lang: string;
  iconHref?: string;
  logoHref?: string;
  homeHref: string;
  clientScriptHref: string;
  searchIndexHref: string;
  nav: DocsNavItem[];
  versions: SwitchOption[];
  locales: SwitchOption[];
  githubUrl?: string;
  isZh: boolean;
}

export function renderLandingRoute(
  input: DocsShellRenderInput & {
    siteTitle: string;
    landing: DocsLandingConfig;
    footerText?: string;
  },
): string {
  return renderHtmlDocument(
    <DocumentShell
      title={input.title}
      description={input.description}
      lang={input.lang}
      iconHref={input.iconHref}
      styles={input.ctx.styles}
      clientScriptHref={input.clientScriptHref}
      searchIndexHref={input.searchIndexHref}
      isZh={input.isZh}
    >
      <Header
        title={input.siteTitle}
        logoHref={input.logoHref}
        homeHref={input.homeHref}
        base={input.ctx.base}
        currentRoute={input.ctx.route}
        nav={input.nav}
        versions={input.versions}
        locales={input.locales}
        githubUrl={input.githubUrl}
        showMenuButton={false}
        isZh={input.isZh}
      />
      <LandingPage
        base={input.ctx.base}
        logoHref={input.logoHref}
        landing={input.landing}
        footerText={input.footerText}
        isZh={input.isZh}
      />
    </DocumentShell>,
  );
}

export function renderDocRoute(
  input: DocsShellRenderInput & {
    siteTitle: string;
    page: ResolvedDocPage;
    sidebar: ResolvedSidebarGroup[];
    outlineTitle: string;
    legacyNotice?: string;
    latestHomeHref?: string;
    footerText?: string;
  },
): string {
  return renderHtmlDocument(
    <DocumentShell
      title={input.title}
      description={input.description}
      lang={input.lang}
      iconHref={input.iconHref}
      styles={input.ctx.styles}
      clientScriptHref={input.clientScriptHref}
      searchIndexHref={input.searchIndexHref}
      isZh={input.isZh}
    >
      <Header
        title={input.siteTitle}
        logoHref={input.logoHref}
        homeHref={input.homeHref}
        base={input.ctx.base}
        currentRoute={input.ctx.route}
        currentSlug={input.page.slug}
        nav={input.nav}
        sidebar={input.sidebar}
        versions={input.versions}
        locales={input.locales}
        githubUrl={input.githubUrl}
        showMenuButton={true}
        isZh={input.isZh}
      />
      <DocPage
        page={input.page}
        sidebar={input.sidebar}
        outlineTitle={input.outlineTitle}
        legacyNotice={input.legacyNotice}
        latestHomeHref={input.latestHomeHref}
        isZh={input.isZh}
        footerText={input.footerText}
      />
    </DocumentShell>,
  );
}

export function renderNotFoundRoute(
  input: DocsShellRenderInput & {
    siteTitle: string;
  },
): string {
  return renderHtmlDocument(
    <DocumentShell
      title={input.title}
      description={input.description}
      lang={input.lang}
      iconHref={input.iconHref}
      styles={input.ctx.styles}
      clientScriptHref={input.clientScriptHref}
      searchIndexHref={input.searchIndexHref}
      isZh={input.isZh}
    >
      <Header
        title={input.siteTitle}
        logoHref={input.logoHref}
        homeHref={input.homeHref}
        base={input.ctx.base}
        currentRoute={input.ctx.route}
        nav={input.nav}
        versions={input.versions}
        locales={input.locales}
        githubUrl={input.githubUrl}
        showMenuButton={false}
        isZh={input.isZh}
      />
      <NotFoundPage homeHref={input.homeHref} isZh={input.isZh} />
    </DocumentShell>,
  );
}
