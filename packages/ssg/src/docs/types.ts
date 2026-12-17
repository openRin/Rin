import type { BrowserMarkdownOptions } from "@openrin/markdown";
import type { MarkdownDocument } from "../types.ts";

export interface DocsNavItem {
  text: string;
  link: string;
  activeMatch?: string;
}

export interface DocsSidebarItem {
  text: string;
  /** Document slug relative to locale root, e.g. "guide/quick-start" or "" for index */
  slug: string;
}

export interface DocsSidebarGroup {
  text: string;
  items: DocsSidebarItem[];
}

export interface DocsLandingAction {
  text: string;
  link: string;
  variant?: "primary" | "secondary";
}

export interface DocsLandingFeature {
  title: string;
  description: string;
  icon?: "zap" | "layers" | "plug" | "terminal" | "shield" | "globe";
}

export interface DocsLandingDeployCard {
  label: string;
  description?: string;
  href: string;
  buttonText?: string;
  buttonImageUrl?: string;
}

export interface DocsLandingShowcase {
  iframeUrl?: string;
  iframeHeight?: number;
  lightImage?: string;
  darkImage?: string;
  alt: string;
  caption?: string;
  href?: string;
}

export interface DocsLandingConfig {
  badge?: string;
  title: string;
  tagline: string;
  actions: DocsLandingAction[];
  deployCard?: DocsLandingDeployCard;
  showcase?: DocsLandingShowcase;
  quickStartCommand?: string;
  quickStartLabel?: string;
  featuresTitle?: string;
  features: DocsLandingFeature[];
}

export interface DocsLocaleConfig {
  id: string;
  label: string;
  dir: string;
  title?: string;
  description?: string;
  outlineTitle?: string;
  nav?: DocsNavItem[];
  sidebar?: DocsSidebarGroup[];
  landing?: DocsLandingConfig;
}

export interface DocsVersionConfig {
  id: string;
  label: string;
  rootDir: string;
  isLegacy?: boolean;
  legacyNotice?: Record<string, string>;
  landing?: boolean;
  locales: DocsLocaleConfig[];
}

export interface DocsMermaidConfig {
  /** Enable browser-side Mermaid rendering (default: true). */
  enabled?: boolean;
  /** ESM (or UMD) script URL loaded in the browser only on pages with Mermaid blocks. */
  scriptUrl?: string;
  /** Optional fallback script URL if scriptUrl fails to load. */
  fallbackScriptUrl?: string;
  /** Optional stylesheet URL injected in the browser when Mermaid blocks are present. */
  cssUrl?: string;
}

export interface DocsSiteConfig {
  title: string;
  description?: string;
  icon?: string;
  logo?: string;
  githubUrl?: string;
  outDir: string;
  base?: string;
  siteUrl?: string;
  publicDir?: string;
  styles?: string[];
  defaultVersion: string;
  defaultLocale: string;
  versions: DocsVersionConfig[];
  markdown?: BrowserMarkdownOptions;
  mermaid?: boolean | DocsMermaidConfig;
  footer?: Record<string, string>;
}

export interface ResolvedSidebarItem {
  text: string;
  slug: string;
  href: string;
  routePath: string;
}

export interface ResolvedSidebarGroup {
  text: string;
  items: ResolvedSidebarItem[];
}

export interface ResolvedDocPage {
  version: string;
  locale: string;
  slug: string;
  routePath: string;
  href: string;
  doc: MarkdownDocument;
  prev?: ResolvedSidebarItem;
  next?: ResolvedSidebarItem;
}

export interface DocsSearchEntry {
  title: string;
  section?: string;
  url: string;
  excerpt: string;
}

export interface SwitchOption {
  id: string;
  label: string;
  href: string;
  active: boolean;
}

export interface LoadedLocaleBundle {
  version: DocsVersionConfig;
  locale: DocsLocaleConfig;
  routePrefix: string;
  homeRoute: string;
  homeHref: string;
  pages: ResolvedDocPage[];
  sidebar: ResolvedSidebarGroup[];
  searchAssetPath: string;
  searchAssetHref: string;
  searchJson: string;
}
