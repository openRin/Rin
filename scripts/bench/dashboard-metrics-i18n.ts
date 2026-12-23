import type { DashboardLocale } from "./dashboard-i18n.ts";

export type MetricLocaleMap = Record<DashboardLocale, string>;

export const DASHBOARD_METRICS_I18N: Record<string, MetricLocaleMap> = {
  // Core bundles
  "bundle/worker/entry": {
    en: "Worker Entry",
    "zh-CN": "Worker 入口",
    "zh-TW": "Worker 入口",
    ja: "Worker エントリ",
  },
  "bundle/worker/total": {
    en: "Worker Total",
    "zh-CN": "Worker 总产物",
    "zh-TW": "Worker 總產物",
    ja: "Worker 合計",
  },
  "bundle/client/core-js": {
    en: "Client Core JS",
    "zh-CN": "客户端核心 JS",
    "zh-TW": "用戶端核心 JS",
    ja: "クライアントコア JS",
  },
  "bundle/client/core-css": {
    en: "Client Core CSS",
    "zh-CN": "客户端核心 CSS",
    "zh-TW": "用戶端核心 CSS",
    ja: "クライアントコア CSS",
  },
  "bundle/client/app": {
    en: "Client App",
    "zh-CN": "客户端应用",
    "zh-TW": "用戶端應用",
    ja: "クライアントアプリ",
  },
  "bundle/client/lazy-vendors": {
    en: "Client Lazy Vendors",
    "zh-CN": "客户端按需依赖",
    "zh-TW": "用戶端按需依賴",
    ja: "クライアント遅延ベンダー",
  },
  "bundle/client/total": {
    en: "Client Total",
    "zh-CN": "客户端总产物",
    "zh-TW": "用戶端總產物",
    ja: "クライアント合計",
  },
  "bundle/admin/entry": {
    en: "Admin Entry",
    "zh-CN": "管理端入口",
    "zh-TW": "管理端入口",
    ja: "管理画面エントリ",
  },
  "bundle/admin/total": {
    en: "Admin Total",
    "zh-CN": "管理端总产物",
    "zh-TW": "管理端總產物",
    ja: "管理画面合計",
  },
  "bundle/theme/classic-css": {
    en: "Classic Theme CSS",
    "zh-CN": "经典主题 CSS",
    "zh-TW": "經典主題 CSS",
    ja: "クラシックテーマ CSS",
  },

  // Built-in plugins (14)
  "plugin/ai-summary": {
    en: "AI Summary",
    "zh-CN": "AI 摘要",
    "zh-TW": "AI 摘要",
    ja: "AI 要約",
  },
  "plugin/analytics": {
    en: "Analytics",
    "zh-CN": "基础统计",
    "zh-TW": "基礎統計",
    ja: "アクセス統計",
  },
  "plugin/analytics-insights": {
    en: "Analytics Insights",
    "zh-CN": "统计洞察",
    "zh-TW": "統計洞察",
    ja: "統計インサイト",
  },
  "plugin/categories": {
    en: "Categories",
    "zh-CN": "分类",
    "zh-TW": "分類",
    ja: "カテゴリ",
  },
  "plugin/comments": {
    en: "Comments",
    "zh-CN": "评论",
    "zh-TW": "留言",
    ja: "コメント",
  },
  "plugin/entries": {
    en: "Entries",
    "zh-CN": "文章与页面",
    "zh-TW": "文章與頁面",
    ja: "記事・ページ",
  },
  "plugin/friends": {
    en: "Friends",
    "zh-CN": "友链",
    "zh-TW": "友鏈",
    ja: "リンク集",
  },
  "plugin/importer": {
    en: "Importer",
    "zh-CN": "数据导入",
    "zh-TW": "資料匯入",
    ja: "インポーター",
  },
  "plugin/media": {
    en: "Media Library",
    "zh-CN": "媒体库",
    "zh-TW": "媒體庫",
    ja: "メディアライブラリ",
  },
  "plugin/moments": {
    en: "Moments",
    "zh-CN": "动态",
    "zh-TW": "動態",
    ja: "つぶやき",
  },
  "plugin/r2-mirror": {
    en: "R2 Mirror",
    "zh-CN": "R2 静态镜像",
    "zh-TW": "R2 靜態鏡像",
    ja: "R2 静的ミラー",
  },
  "plugin/revisions": {
    en: "Revisions",
    "zh-CN": "修订历史",
    "zh-TW": "修訂歷史",
    ja: "リビジョン履歴",
  },
  "plugin/search": {
    en: "Search",
    "zh-CN": "搜索",
    "zh-TW": "搜尋",
    ja: "検索",
  },
  "plugin/tags": {
    en: "Tags",
    "zh-CN": "标签",
    "zh-TW": "標籤",
    ja: "タグ",
  },

  // D1 roundtrips
  "perf/d1/api-site": {
    en: "API · Site Config",
    "zh-CN": "API · 站点配置",
    "zh-TW": "API · 站點設定",
    ja: "API · サイト設定",
  },
  "perf/d1/api-entries-list": {
    en: "API · Entries List",
    "zh-CN": "API · 文章列表",
    "zh-TW": "API · 文章列表",
    ja: "API · 記事一覧",
  },
  "perf/d1/api-entry-detail": {
    en: "API · Entry Detail",
    "zh-CN": "API · 文章详情",
    "zh-TW": "API · 文章詳情",
    ja: "API · 記事詳細",
  },
  "perf/d1/api-entry-create": {
    en: "API · Create Entry",
    "zh-CN": "API · 创建文章",
    "zh-TW": "API · 建立文章",
    ja: "API · 記事作成",
  },
  "perf/d1/api-tags": {
    en: "API · Tags List",
    "zh-CN": "API · 标签列表",
    "zh-TW": "API · 標籤列表",
    ja: "API · タグ一覧",
  },
  "perf/d1/api-search": {
    en: "API · Search",
    "zh-CN": "API · 搜索",
    "zh-TW": "API · 搜尋",
    ja: "API · 検索",
  },
  "perf/d1/ssr-home": {
    en: "SSR · Home Page",
    "zh-CN": "SSR · 首页",
    "zh-TW": "SSR · 首頁",
    ja: "SSR · トップページ",
  },
  "perf/d1/ssr-entry": {
    en: "SSR · Entry Page",
    "zh-CN": "SSR · 文章页",
    "zh-TW": "SSR · 文章頁",
    ja: "SSR · 記事ページ",
  },
  "perf/d1/ssr-tags": {
    en: "SSR · Tags Page",
    "zh-CN": "SSR · 标签页",
    "zh-TW": "SSR · 標籤頁",
    ja: "SSR · タグページ",
  },

  // Latency benchmarks
  "perf/cold-start/worker-module": {
    en: "Cold Start · Worker Module",
    "zh-CN": "冷启动 · Worker 模块",
    "zh-TW": "冷啟動 · Worker 模組",
    ja: "コールドスタート · Worker",
  },
  "perf/ssr/home": {
    en: "SSR · Home Render",
    "zh-CN": "SSR · 首页渲染",
    "zh-TW": "SSR · 首頁渲染",
    ja: "SSR · トップ描画",
  },
  "perf/ssr/entry": {
    en: "SSR · Entry Render",
    "zh-CN": "SSR · 文章页渲染",
    "zh-TW": "SSR · 文章頁渲染",
    ja: "SSR · 記事描画",
  },
  "perf/ssr/tags": {
    en: "SSR · Tags Render",
    "zh-CN": "SSR · 标签页渲染",
    "zh-TW": "SSR · 標籤頁渲染",
    ja: "SSR · タグ描画",
  },
  "perf/api/site": {
    en: "API · Site Config",
    "zh-CN": "API · 站点配置",
    "zh-TW": "API · 站點設定",
    ja: "API · サイト設定",
  },
  "perf/api/entries-list": {
    en: "API · Entries List",
    "zh-CN": "API · 文章列表",
    "zh-TW": "API · 文章列表",
    ja: "API · 記事一覧",
  },
  "perf/api/entry-detail": {
    en: "API · Entry Detail",
    "zh-CN": "API · 文章详情",
    "zh-TW": "API · 文章詳情",
    ja: "API · 記事詳細",
  },
  "perf/api/entry-create": {
    en: "API · Create Entry",
    "zh-CN": "API · 创建文章",
    "zh-TW": "API · 建立文章",
    ja: "API · 記事作成",
  },
  "perf/api/search": {
    en: "API · Search",
    "zh-CN": "API · 搜索",
    "zh-TW": "API · 搜尋",
    ja: "API · 検索",
  },

  // Free-Tier Daily Budget resources
  "budget/d1_rows_written": {
    en: "D1 Rows Written",
    "zh-CN": "D1 写入行数",
    "zh-TW": "D1 寫入行數",
    ja: "D1 書き込み行数",
  },
  "budget/d1_rows_read": {
    en: "D1 Rows Read",
    "zh-CN": "D1 读取行数",
    "zh-TW": "D1 讀取行數",
    ja: "D1 読み込み行数",
  },
  "budget/d1_storage_bytes": {
    en: "D1 Storage",
    "zh-CN": "D1 存储容量",
    "zh-TW": "D1 儲存容量",
    ja: "D1 ストレージ",
  },
  "budget/worker_requests": {
    en: "Worker Requests",
    "zh-CN": "Worker 请求数",
    "zh-TW": "Worker 請求數",
    ja: "Worker リクエスト数",
  },
  "budget/worker_cpu_p95_ms": {
    en: "Worker CPU (Hot-Path p95)",
    "zh-CN": "Worker CPU (热路径 p95)",
    "zh-TW": "Worker CPU (熱路徑 p95)",
    ja: "Worker CPU (ホットパス p95)",
  },
  "budget/r2_storage_bytes": {
    en: "R2 Storage",
    "zh-CN": "R2 存储容量",
    "zh-TW": "R2 儲存容量",
    ja: "R2 ストレージ",
  },
  "budget/r2_class_a_ops": {
    en: "R2 Class A Ops",
    "zh-CN": "R2 Class A 操作",
    "zh-TW": "R2 Class A 操作",
    ja: "R2 Class A 操作",
  },
  "budget/r2_class_b_ops": {
    en: "R2 Class B Ops",
    "zh-CN": "R2 Class B 操作",
    "zh-TW": "R2 Class B 操作",
    ja: "R2 Class B 操作",
  },
  "budget/queue_ops": {
    en: "Queue Ops",
    "zh-CN": "Queue 操作",
    "zh-TW": "Queue 操作",
    ja: "Queue 操作",
  },

  // Code Health & Entropy metrics
  "health/src_loc": {
    en: "Source LOC",
    "zh-CN": "源码行数",
    "zh-TW": "原始碼行數",
    ja: "ソース行数",
  },
  "health/test_loc": {
    en: "Test LOC",
    "zh-CN": "测试行数",
    "zh-TW": "測試行數",
    ja: "テスト行数",
  },
  "health/test_src_ratio": {
    en: "Test / Source Ratio",
    "zh-CN": "测试 / 源码比",
    "zh-TW": "測試 / 原始碼比",
    ja: "テスト / ソース比",
  },
  "health/jscpd_dup_pct": {
    en: "Duplication % (jscpd)",
    "zh-CN": "代码重复率 (jscpd)",
    "zh-TW": "程式碼重複率 (jscpd)",
    ja: "重複率 (jscpd)",
  },
  "health/jscpd_clones": {
    en: "Exact Clones (jscpd)",
    "zh-CN": "重复片段数 (jscpd)",
    "zh-TW": "重複片段數 (jscpd)",
    ja: "重複ブロック数 (jscpd)",
  },
  "health/knip_total": {
    en: "knip Total Issues",
    "zh-CN": "knip 总问题数",
    "zh-TW": "knip 總問題數",
    ja: "knip 検出総数",
  },
  "health/knip_unused_files": {
    en: "Unused Files (knip)",
    "zh-CN": "未使用文件 (knip)",
    "zh-TW": "未使用檔案 (knip)",
    ja: "未使用ファイル (knip)",
  },
  "health/knip_unused_exports": {
    en: "Unused Exports & Types",
    "zh-CN": "未使用导出与类型",
    "zh-TW": "未使用匯出與型別",
    ja: "未使用エクスポート・型",
  },
  "health/knip_unused_deps": {
    en: "Unused / Unlisted Deps",
    "zh-CN": "冗余 / 未声明依赖",
    "zh-TW": "冗餘 / 未宣告依賴",
    ja: "未使用・未宣言依存",
  },
};
