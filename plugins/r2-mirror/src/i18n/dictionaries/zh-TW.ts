export const r2MirrorAdmin = {
  adminSettings: {
    mirrorBannerTitle: "建議首次產生靜態頁面快取",
    mirrorBannerDesc:
      "偵測到已綁定靜態頁面快取儲存桶（{{name}}），但尚未產生靜態 HTML 快取。點擊下方按鈕完成首次產生後，後續發布與編輯會自動增量更新。",
    mirrorStaleTitle: "靜態頁面快取待重新整理",
    mirrorStaleBadge: "待重新整理",
    mirrorStaleDesc:
      "主題、站點設定或模組等全站級變動已儲存，但尚未同步到 R2 靜態頁面快取。你可以先完成所有調整，再一次性全量重新整理。",
    mirrorRebuildNow: "立即重新整理靜態快取",
    mirrorRebuildRequiredToast:
      "變動已儲存。全站級變更不會自動全量重建，完成全部調整後請點擊右下角提示中的「立即重新整理靜態快取」。",
    mirrorUnifiedTitle: "內容渲染與靜態快取待更新",
    mirrorUnifiedDesc:
      "偵測到 {{count}} 篇文章使用了舊版渲染格式，將先更新內容再重新整理靜態快取。",
    mirrorUnifiedAction: "一鍵更新並重新整理",
    mirrorRerenderPreparing: "正在準備更新舊版渲染...",
    mirrorRerenderProgress: "正在更新舊版渲染（{{done}}/{{total}}）",
    mirrorRerenderHint: "完成後將自動重新整理 R2 靜態頁面快取，請勿關閉頁面。",
    mirrorRerenderPartialFailed:
      "已更新 {{completed}} 篇，{{failed}} 篇失敗，已中止靜態快取重新整理。",
    mirrorRerenderFailed: "更新舊版渲染失敗，已中止靜態快取重新整理。",
    mirrorSection: "靜態頁面加速",
    r2CacheSection: "靜態快取策略",
    r2CacheSectionDesc:
      "設定靜態 HTML 頁面與媒體物件的 Cache-Control 回應標頭。HTML 頁面預設不設定 max-age（no-cache），儲存後將標記靜態快取為待重新整理，請依需要點擊「立即重新整理靜態快取」使新標頭生效。",
    r2CacheHtmlTitle: "HTML 頁面",
    r2CacheHtmlDesc: "文章、頁面、首頁、歸檔與標籤頁（預設 no-cache，不設定 max-age）",
    r2CacheFeedsTitle: "訂閱與網站地圖",
    r2CacheFeedsDesc: "RSS、Atom、JSON Feed 與 sitemap.xml",
    r2CacheMediaTitle: "媒體資源",
    r2CacheMediaDesc: "新上傳的圖片與衍生縮圖（/blob/*），含 R2 物件中繼資料與回應標頭",
    r2CachePolicyLabel: "快取策略",
    r2CachePolicyNoCache: "每次向來源/邊緣協商驗證（no-cache）",
    r2CachePolicyRevalidate: "邊緣快取 + 瀏覽器每次驗證（public, no-cache）",
    r2CachePolicyPublic: "公開快取（public, max-age）",
    r2CachePolicyImmutable: "永久不可變快取（immutable）",
    r2CachePolicyNoStore: "禁止任何快取（no-store）",
    r2CachePolicyCustom: "自訂 Cache-Control",
    r2CacheMaxAge: "max-age（秒）",
    r2CacheSMaxAge: "s-maxage（秒，可選）",
    r2CacheSwr: "stale-while-revalidate（秒，可選）",
    r2CacheCustomHeader: "自訂 Cache-Control 值",
    r2CachePreview: "生效回應標頭",
    mirrorSectionDesc:
      "將公開頁面預渲染為靜態 HTML 存入 Cloudflare R2，實現靜態站級存取速度。發布、編輯與評論時會自動增量更新對應頁面；主題切換、站點設定、模組開關或批次匯入等全站級變更會標記快取為待重新整理，完成全部調整後可一鍵全量重建。",
    mirrorSyncedPages: "已快取 {{count}} 個靜態頁面",
    mirrorSyncNow: "立即產生靜態快取",
    mirrorRebuild: "重新全量產生",
    mirrorSyncing: "正在產生...",
    mirrorSynced: "靜態頁面快取已更新：寫入 {{written}} 個檔案，耗時 {{durationMs}} ms。",
    mirrorSyncFailed: "更新靜態頁面快取失敗",
    mirrorSyncStarted: "已啟動後台全量快取產生，可安全關閉頁面。",
    mirrorProgressPreparing: "正在後台準備靜態快取產生任務...",
    mirrorProgressRunning: "正在後台產生靜態頁面快取：{{completed}} / {{total}} 頁（{{percent}}%）",
    mirrorBackgroundHint:
      "此任務在 Cloudflare Worker 伺服器端後台執行，可隨時離開本頁或關閉瀏覽器。",
  },
} as const;
