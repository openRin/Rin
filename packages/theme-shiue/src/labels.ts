import type { SupportedLocale } from "@rin/contracts/lite";

export interface ShiueLabels {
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
  tocShortLabel: string;
  licenseBefore: string;
  licenseAfter: string;
  tagsCount: (count: number) => string;
  friendsCount: (count: number) => string;
  browseTags: string;
  searchLink: string;
}

const LABELS: Record<SupportedLocale, ShiueLabels> = {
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
    tocShortLabel: "目录",
    licenseBefore: "本文采用 ",
    licenseAfter: " 许可，转载请注明出处。",
    tagsCount: (count) => `共 ${count} 个标签`,
    friendsCount: (count) => `${count} 位朋友`,
    browseTags: "浏览归档",
    searchLink: "搜索文章 →",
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
    tocShortLabel: "目錄",
    licenseBefore: "本文採用 ",
    licenseAfter: " 授權，轉載請註明出處。",
    tagsCount: (count) => `共 ${count} 個標籤`,
    friendsCount: (count) => `${count} 位朋友`,
    browseTags: "瀏覽歸檔",
    searchLink: "搜尋文章 →",
  },
  en: {
    articlesHeading: "Articles",
    skipToContent: "Skip to content",
    menuOpen: "Open navigation menu",
    menuClose: "Close navigation menu",
    light: "Light",
    system: "System",
    dark: "Dark",
    appearanceGroup: "Appearance",
    awayHeading: "Temporarily away",
    tocLabel: "Table of contents",
    tocShortLabel: "Contents",
    licenseBefore: "Licensed under ",
    licenseAfter: ". Please credit when sharing.",
    tagsCount: (count) => `${count} tags`,
    friendsCount: (count) => `${count} friends`,
    browseTags: "Browse archive",
    searchLink: "Search posts →",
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
    tocShortLabel: "目次",
    licenseBefore: "この記事は ",
    licenseAfter: " ライセンスの下で公開されています。",
    tagsCount: (count) => `${count} 個のタグ`,
    friendsCount: (count) => `${count} 人のフレンド`,
    browseTags: "アーカイブを見る",
    searchLink: "記事を検索 →",
  },
};

export function getShiueLabels(locale: SupportedLocale): ShiueLabels {
  return LABELS[locale] ?? LABELS["zh-CN"];
}
