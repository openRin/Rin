export const r2MirrorAdmin = {
  adminSettings: {
    mirrorBannerTitle: "初回の静的ページキャッシュ生成を推奨",
    mirrorBannerBadge: "初回未生成",
    mirrorBannerDesc:
      "静的ページキャッシュ用バケット（{{name}}）がバインドされていますが、初回キャッシュが未生成です。今すぐ全量生成すると、以降の更新は自動で差分更新されます。",
    mirrorStaleTitle: "静的ページキャッシュの更新が必要です",
    mirrorStaleBadge: "更新待ち",
    mirrorStaleDesc:
      "テーマ、サイト設定、モジュールなどのサイト全体に関わる変更は保存されましたが、R2 の静的ページキャッシュにはまだ反映されていません。すべての調整を終えてから、一括で更新してください。",
    mirrorRebuildNow: "静的キャッシュを更新",
    mirrorRebuildRequiredToast:
      "変更を保存しました。サイト全体の変更は自動再生成されません。調整完了後、右下の案内から「静的キャッシュを更新」をクリックしてください。",
    mirrorSection: "静的ページキャッシュ",
    r2CacheSection: "キャッシュポリシー",
    r2CacheSectionDesc:
      "R2 上の静的 HTML ページおよびメディアオブジェクトの Cache-Control ヘッダーを設定します。HTML ページは既定で max-age なし（no-cache）です。保存するとキャッシュが更新待ちになり、「静的キャッシュを更新」で反映されます。",
    r2CacheHtmlTitle: "HTML ページ",
    r2CacheHtmlDesc: "記事、固定ページ、ホーム、アーカイブ、タグ（既定は no-cache）",
    r2CacheFeedsTitle: "フィード & サイトマップ",
    r2CacheFeedsDesc: "RSS、Atom、JSON Feed、sitemap.xml",
    r2CacheMediaTitle: "メディアリソース",
    r2CacheMediaDesc: "新規アップロード画像・サムネイル（/blob/*）の R2 メタデータとレスポンス",
    r2CachePolicyLabel: "キャッシュポリシー",
    r2CachePolicyNoCache: "毎回再検証（no-cache）",
    r2CachePolicyRevalidate: "エッジキャッシュ + ブラウザ再検証（public, no-cache）",
    r2CachePolicyPublic: "パブリックキャッシュ（public, max-age）",
    r2CachePolicyImmutable: "不変キャッシュ（immutable）",
    r2CachePolicyNoStore: "キャッシュ無効（no-store）",
    r2CachePolicyCustom: "カスタム Cache-Control",
    r2CacheMaxAge: "max-age（秒）",
    r2CacheSMaxAge: "s-maxage（秒・任意）",
    r2CacheSwr: "stale-while-revalidate（秒・任意）",
    r2CacheCustomHeader: "カスタム Cache-Control 値",
    r2CachePreview: "適用ヘッダー",
    mirrorSectionDesc:
      "公開ページを静的 HTML として Cloudflare R2 に事前生成し、静的サイト並みの速度で配信します。記事の投稿・編集・コメントは自動で差分更新され、テーマ変更・サイト設定・モジュール切替・一括インポートなどのサイト全体の変更時はワンクリックで全量再生成できます。",
    mirrorSyncedPages: "{{count}} ページキャッシュ済み",
    mirrorSyncNow: "静的キャッシュを生成",
    mirrorRebuild: "全量再生成",
    mirrorSyncing: "生成中...",
    mirrorSynced: "静的ページキャッシュ更新完了：{{written}} 件書き込み（{{durationMs}} ms）",
    mirrorSyncFailed: "静的ページキャッシュの更新に失敗しました",
    mirrorSyncStarted:
      "バックグラウンドでのキャッシュ生成を開始しました。ページを閉じても問題ありません。",
    mirrorProgressPreparing: "バックグラウンドでのキャッシュ生成を準備中...",
    mirrorProgressRunning:
      "バックグラウンドでキャッシュ生成中：{{completed}} / {{total}} ページ（{{percent}}%）",
    mirrorBackgroundHint:
      "Cloudflare Workers のバックグラウンドで実行されるため、このページを閉じても処理は継続されます。",
  },
} as const;
