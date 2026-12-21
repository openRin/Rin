import type { SupportedLocale } from "@openrin/contracts/lite";

export interface ClassicLabels {
  articlesHeading: string;
  skipToContent: string;
  menuOpen: string;
  menuClose: string;
  navMore: string;
  light: string;
  system: string;
  dark: string;
  appearanceGroup: string;
  tocLabel: string;
  rssHeading: string;
  protectedBadge: string;
  protectedTitle: string;
  protectedDesc: string;
  passwordHintLabel: string;
  passwordPlaceholder: string;
  showPassword: string;
  hidePassword: string;
  unlockButton: string;
  postCount: (count: number) => string;
  tagsCount: (count: number) => string;
  categoriesCount: (count: number) => string;
  momentsCount: (count: number) => string;
  friendNoticeButton: string;
  friendNoticeTitle: string;
  closeDialog: string;
}

const LABELS: Record<SupportedLocale, ClassicLabels> = {
  "zh-CN": {
    articlesHeading: "文章",
    skipToContent: "跳至正文",
    menuOpen: "打开导航菜单",
    menuClose: "关闭导航菜单",
    navMore: "更多",
    light: "浅色",
    system: "跟随系统",
    dark: "深色",
    appearanceGroup: "外观模式",
    tocLabel: "文章目录",
    rssHeading: "RSS 订阅",
    protectedBadge: "加密",
    protectedTitle: "此文章已加密",
    protectedDesc: "输入访问密码即可查看完整内容",
    passwordHintLabel: "密码提示",
    passwordPlaceholder: "输入访问密码",
    showPassword: "显示密码",
    hidePassword: "隐藏密码",
    unlockButton: "解锁阅读",
    postCount: (count) => `共 ${count} 篇文章`,
    tagsCount: (count) => `共 ${count} 个标签`,
    categoriesCount: (count) => `共 ${count} 个分类`,
    momentsCount: (count) => `共 ${count} 条`,
    friendNoticeButton: "申请须知",
    friendNoticeTitle: "申请须知",
    closeDialog: "关闭",
  },
  "zh-TW": {
    articlesHeading: "文章",
    skipToContent: "跳至正文",
    menuOpen: "開啟導航選單",
    menuClose: "關閉導航選單",
    navMore: "更多",
    light: "淺色",
    system: "跟隨系統",
    dark: "深色",
    appearanceGroup: "外觀模式",
    tocLabel: "文章目錄",
    rssHeading: "RSS 訂閱",
    protectedBadge: "加密",
    protectedTitle: "此文章已加密",
    protectedDesc: "輸入存取密碼即可查看完整內容",
    passwordHintLabel: "密碼提示",
    passwordPlaceholder: "輸入存取密碼",
    showPassword: "顯示密碼",
    hidePassword: "隱藏密碼",
    unlockButton: "解鎖閱讀",
    postCount: (count) => `共 ${count} 篇文章`,
    tagsCount: (count) => `共 ${count} 個標籤`,
    categoriesCount: (count) => `共 ${count} 個分類`,
    momentsCount: (count) => `共 ${count} 則`,
    friendNoticeButton: "申請須知",
    friendNoticeTitle: "申請須知",
    closeDialog: "關閉",
  },
  en: {
    articlesHeading: "Articles",
    skipToContent: "Skip to content",
    menuOpen: "Open menu",
    menuClose: "Close menu",
    navMore: "More",
    light: "Light",
    system: "System",
    dark: "Dark",
    appearanceGroup: "Appearance",
    tocLabel: "Contents",
    rssHeading: "RSS Feed",
    protectedBadge: "Protected",
    protectedTitle: "Password Protected",
    protectedDesc: "Enter the password to view the full post",
    passwordHintLabel: "Hint",
    passwordPlaceholder: "Enter password",
    showPassword: "Show password",
    hidePassword: "Hide password",
    unlockButton: "Unlock",
    postCount: (count) => `${count} posts`,
    tagsCount: (count) => `${count} tags`,
    categoriesCount: (count) => `${count} categories`,
    momentsCount: (count) => `${count} moments`,
    friendNoticeButton: "Guidelines",
    friendNoticeTitle: "Friend Link Guidelines",
    closeDialog: "Close",
  },
  ja: {
    articlesHeading: "記事",
    skipToContent: "本文へスキップ",
    menuOpen: "メニューを開く",
    menuClose: "メニューを閉じる",
    navMore: "その他",
    light: "ライト",
    system: "システム",
    dark: "ダーク",
    appearanceGroup: "外観モード",
    tocLabel: "目次",
    rssHeading: "RSS フィード",
    protectedBadge: "保護済み",
    protectedTitle: "パスワード保護された記事",
    protectedDesc: "閲覧するにはパスワードを入力してください",
    passwordHintLabel: "ヒント",
    passwordPlaceholder: "パスワードを入力",
    showPassword: "パスワードを表示",
    hidePassword: "パスワードを隠す",
    unlockButton: "ロック解除",
    postCount: (count) => `${count} 件の記事`,
    tagsCount: (count) => `${count} 件のタグ`,
    categoriesCount: (count) => `${count} 件のカテゴリー`,
    momentsCount: (count) => `${count} 件`,
    friendNoticeButton: "申請案内",
    friendNoticeTitle: "リンク申請案内",
    closeDialog: "閉じる",
  },
};

export function getClassicLabels(locale: SupportedLocale): ClassicLabels {
  return LABELS[locale] ?? LABELS["zh-CN"];
}
