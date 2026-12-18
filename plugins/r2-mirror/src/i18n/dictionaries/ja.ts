export const r2MirrorAdmin = {
  adminSettings: {
    mirrorBannerTitle: "初回の静的ミラー同期を推奨",
    mirrorBannerBadge: "初回未同期",
    mirrorBannerDesc:
      "静的ミラーバケット（{{name}}）がバインドされていますが、初回ミラーが未実行です。今すぐ全量同期すると、以降の更新は自動で差分同期されます。",
    mirrorStaleTitle: "サイト静的ミラーの更新が必要です",
    mirrorStaleBadge: "更新待ち",
    mirrorStaleDesc:
      "テーマ、サイト設定、モジュールなどのサイト全体に関わる変更は保存されましたが、R2 静的ミラーにはまだ反映されていません。すべての調整を終えてから、一括で再構築してください。",
    mirrorRebuildNow: "静的ミラーを更新",
    mirrorRebuildRequiredToast:
      "変更を保存しました。サイト全体の変更は自動再構築されません。調整完了後、右下の案内から「静的ミラーを更新」をクリックしてください。",
    mirrorSection: "R2 静的ミラー",
    r2CacheSection: "R2 キャッシュポリシー",
    r2CacheSectionDesc:
      "R2 静的ミラーおよびメディアオブジェクトの Cache-Control ヘッダーを設定します。HTML ページは既定で max-age なし（no-cache）です。保存するとミラーが更新待ちになり、「静的ミラーを更新」で反映されます。",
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
      "ライトスルーミラーは記事の投稿・編集・コメントを自動で差分同期します。テーマ変更、サイト設定、モジュール切替、一括インポートなどサイト全体の変更時は、調整後にワンクリックで全量再構築できます。",
    mirrorSyncedPages: "{{count}} ページ同期済み",
    mirrorSyncNow: "今すぐミラー同期",
    mirrorRebuild: "全量再同期",
    mirrorSyncing: "同期中...",
    mirrorSynced: "ミラー同期完了：{{written}} 件書き込み（{{durationMs}} ms）",
    mirrorSyncFailed: "静的ミラーの同期に失敗しました",
    mirrorSyncStarted: "バックグラウンド同期を開始しました。ページを閉じても問題ありません。",
    mirrorProgressPreparing: "バックグラウンド同期を準備中...",
    mirrorProgressRunning:
      "バックグラウンドで同期中：{{completed}} / {{total}} ページ（{{percent}}%）",
    mirrorBackgroundHint:
      "Cloudflare Workers のバックグラウンドで実行されるため、このページを閉じても処理は継続されます。",
  },
} as const;
