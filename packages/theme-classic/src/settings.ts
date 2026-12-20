import type { ThemeSettingsSchema } from "@openrin/contracts/lite";

export const themeClassicSettingsSchema = [
  {
    key: "accentColor",
    label: "Accent Color",
    description: "Primary accent color used for links, buttons, and highlights",
    i18n: {
      "zh-CN": {
        label: "强调色",
        description: "用于链接、按钮与高亮元素的主强调色",
      },
      "zh-TW": {
        label: "強調色",
        description: "用於連結、按鈕與醒目元素的主強調色",
      },
      ja: {
        label: "アクセントカラー",
        description: "リンク・ボタン・ハイライトに使われるメインの強調色",
      },
    },
    type: "color",
    defaultValue: "#fc466b",
  },
  {
    key: "headerLayout",
    label: "Header Layout",
    description: "Visual style of the top navigation bar",
    i18n: {
      "zh-CN": {
        label: "顶栏样式",
        description: "顶部导航栏的外观样式",
      },
      "zh-TW": {
        label: "頂欄樣式",
        description: "頂部導覽列的外觀樣式",
      },
      ja: {
        label: "ヘッダーレイアウト",
        description: "トップナビゲーションバーの表示スタイル",
      },
    },
    type: "select",
    defaultValue: "classic",
    options: [
      {
        label: "Floating Bar",
        value: "classic",
        i18n: {
          "zh-CN": "悬浮圆角栏",
          "zh-TW": "懸浮圓角欄",
          ja: "フローティングバー",
        },
      },
      {
        label: "Compact",
        value: "compact",
        i18n: {
          "zh-CN": "紧凑单行",
          "zh-TW": "緊湊單行",
          ja: "コンパクト",
        },
      },
    ],
  },
  {
    key: "showCompactDescription",
    label: "Show Subtitle in Compact Header",
    description:
      "Display the site description below the title when using the compact single-row header on desktop",
    i18n: {
      "zh-CN": {
        label: "紧凑顶栏显示副标题",
        description: "桌面端使用紧凑单行顶栏时，在站点名称下方显示站点简介",
      },
      "zh-TW": {
        label: "緊湊頂欄顯示副標題",
        description: "桌面端使用緊湊單行頂欄時，在網站名稱下方顯示網站簡介",
      },
      ja: {
        label: "コンパクトヘッダーにサブタイトルを表示",
        description: "デスクトップでコンパクトヘッダー使用時、サイト名の下に説明文を表示します",
      },
    },
    type: "boolean",
    defaultValue: false,
  },
  {
    key: "headerBehavior",
    label: "Header Behavior",
    description: "How the header behaves when scrolling the page",
    i18n: {
      "zh-CN": {
        label: "顶栏行为",
        description: "页面滚动时顶部导航栏的显示方式",
      },
      "zh-TW": {
        label: "頂欄行為",
        description: "頁面捲動時頂部導覽列的顯示方式",
      },
      ja: {
        label: "ヘッダーの挙動",
        description: "ページをスクロールした際のヘッダー動作",
      },
    },
    type: "select",
    defaultValue: "fixed",
    options: [
      {
        label: "Fixed",
        value: "fixed",
        i18n: {
          "zh-CN": "固定顶部",
          "zh-TW": "固定頂部",
          ja: "上部固定",
        },
      },
      {
        label: "Static",
        value: "static",
        i18n: {
          "zh-CN": "随页面滚动",
          "zh-TW": "隨頁面捲動",
          ja: "通常スクロール",
        },
      },
      {
        label: "Hide on scroll",
        value: "reveal",
        i18n: {
          "zh-CN": "上滑显示",
          "zh-TW": "上滑顯示",
          ja: "上スクロールで表示",
        },
      },
    ],
  },
  {
    key: "feedLayout",
    label: "Feed Layout",
    description: "Post listing layout on home and tag pages",
    i18n: {
      "zh-CN": {
        label: "列表布局",
        description: "首页与标签页的文章列表排列方式",
      },
      "zh-TW": {
        label: "列表版面",
        description: "首頁與標籤頁的文章列表排列方式",
      },
      ja: {
        label: "フィード表示形式",
        description: "ホーム・タグページでの記事一覧の配置",
      },
    },
    type: "select",
    defaultValue: "list",
    options: [
      {
        label: "Card List",
        value: "list",
        i18n: {
          "zh-CN": "单栏列表",
          "zh-TW": "單欄列表",
          ja: "リスト",
        },
      },
      {
        label: "Two-Column Grid",
        value: "masonry",
        i18n: {
          "zh-CN": "双列网格",
          "zh-TW": "雙欄網格",
          ja: "2カラムグリッド",
        },
      },
    ],
  },
  {
    key: "feedCardVariant",
    label: "Card Style",
    description: "Visual style of each post card in the feed",
    i18n: {
      "zh-CN": {
        label: "卡片样式",
        description: "文章列表中每张卡片的视觉风格",
      },
      "zh-TW": {
        label: "卡片樣式",
        description: "文章列表中每張卡片的視覺風格",
      },
      ja: {
        label: "カードスタイル",
        description: "記事一覧における各カードのビジュアルスタイル",
      },
    },
    type: "select",
    defaultValue: "default",
    options: [
      {
        label: "Default Card",
        value: "default",
        i18n: {
          "zh-CN": "经典卡片",
          "zh-TW": "經典卡片",
          ja: "標準カード",
        },
      },
      {
        label: "Editorial Card",
        value: "editorial",
        i18n: {
          "zh-CN": "杂志卡片",
          "zh-TW": "雜誌卡片",
          ja: "エディトリアルカード",
        },
      },
    ],
  },
  {
    key: "showCoverInList",
    label: "Show Cover Image in List",
    description: "Display article cover images on post cards in the feed",
    i18n: {
      "zh-CN": {
        label: "文章列表显示封面图",
        description: "在文章列表卡片中展示文章封面图",
      },
      "zh-TW": {
        label: "文章列表顯示封面圖",
        description: "在文章列表卡片中顯示文章封面圖",
      },
      ja: {
        label: "記事一覧でカバー画像を表示",
        description: "記事一覧のカードにカバー画像を表示します",
      },
    },
    type: "boolean",
    defaultValue: true,
  },
  {
    key: "invertSvgLogoInDark",
    label: "Invert SVG Logo in Dark Mode",
    description: "Automatically invert monochrome SVG logos for better contrast in dark mode",
    i18n: {
      "zh-CN": {
        label: "深色模式反色 SVG 图标",
        description: "在深色模式下自动反色单色 SVG 图标以提升对比度",
      },
      "zh-TW": {
        label: "深色模式反色 SVG 圖示",
        description: "在深色模式下自動反色單色 SVG 圖示以提升對比度",
      },
      ja: {
        label: "ダークモードでSVGロゴを反転",
        description: "ダークモード時に単色SVGロゴを自動で反転して視認性を高めます",
      },
    },
    type: "boolean",
    defaultValue: true,
  },
  {
    key: "showAdminEntry",
    label: "Show Admin Entry",
    description: "Show a quick link to the admin dashboard in the navigation bar",
    i18n: {
      "zh-CN": {
        label: "显示管理后台入口",
        description: "在顶部导航栏显示快速进入管理后台的入口图标",
      },
      "zh-TW": {
        label: "顯示管理後台入口",
        description: "在頂部導覽列顯示快速進入管理後台的入口圖示",
      },
      ja: {
        label: "管理画面への入口を表示",
        description: "ナビゲーションバーに管理画面へのクイックリンクを表示します",
      },
    },
    type: "boolean",
    defaultValue: true,
  },
] as const satisfies ThemeSettingsSchema;
