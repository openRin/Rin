import type { SupportedLocale } from "@rin/contracts/lite";

export interface ClassicLabels {
  articlesHeading: string;
  skipToContent: string;
  menuOpen: string;
  menuClose: string;
  light: string;
  system: string;
  dark: string;
  appearanceGroup: string;
  awayHeading: string;
  tocLabel: string;
  postCount: (count: number) => string;
}

const LABELS: Record<SupportedLocale, ClassicLabels> = {
  "zh-CN": {
    articlesHeading: "文章",
    skipToContent: "跳至正文",
    menuOpen: "打开导航菜单",
    menuClose: "关闭导航菜单",
    light: "浅色",
    system: "跟随系统",
    dark: "深色",
    appearanceGroup: "外观模式",
    awayHeading: "暂时离开",
    tocLabel: "文章目录",
    postCount: (count) => `共 ${count} 篇文章`,
  },
  "zh-TW": {
    articlesHeading: "文章",
    skipToContent: "跳至正文",
    menuOpen: "開啟導航選單",
    menuClose: "關閉導航選單",
    light: "淺色",
    system: "跟隨系統",
    dark: "深色",
    appearanceGroup: "外觀模式",
    awayHeading: "暫時離開",
    tocLabel: "文章目錄",
    postCount: (count) => `共 ${count} 篇文章`,
  },
  en: {
    articlesHeading: "Articles",
    skipToContent: "Skip to content",
    menuOpen: "Open menu",
    menuClose: "Close menu",
    light: "Light",
    system: "System",
    dark: "Dark",
    appearanceGroup: "Appearance",
    awayHeading: "Temporarily away",
    tocLabel: "Contents",
    postCount: (count) => `${count} posts`,
  },
  ja: {
    articlesHeading: "記事",
    skipToContent: "本文へスキップ",
    menuOpen: "メニューを開く",
    menuClose: "メニューを閉じる",
    light: "ライト",
    system: "システム",
    dark: "ダーク",
    appearanceGroup: "外観モード",
    awayHeading: "一時離脱中",
    tocLabel: "目次",
    postCount: (count) => `${count} 件の記事`,
  },
};

export function getClassicLabels(locale: SupportedLocale): ClassicLabels {
  return LABELS[locale] ?? LABELS["zh-CN"];
}
