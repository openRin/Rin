export const r2MirrorAdmin = {
  adminSettings: {
    mirrorRebuildNow: "静的キャッシュを更新",
    mirrorTaskFull: "静的キャッシュを全量更新",
    mirrorTaskEntryHot: "記事・ホームのキャッシュを即時更新",
    mirrorTaskEntryTail: "アーカイブ・フィードのキャッシュを更新",
    mirrorTaskDeps: "影響を受けた静的ページを更新",
    mirrorTaskPlugin: "プラグインの静的キャッシュを更新",
    mirrorNoticeInitTitle: "R2 静的キャッシュを初期化中",
    mirrorNoticeInitDesc:
      "初回ビルドが完了するまで、R2 Mirror 経由の公開ページが一時的に 404 を返す場合があります。",
    mirrorNoticeSyncNow: "今すぐ同期",
    mirrorNoticeScheduledFullTitle: "サイト全体のキャッシュ更新を予約済み",
    mirrorNoticeScheduledTailTitle: "アーカイブ・フィードのキャッシュ更新を予約済み",
    mirrorNoticeScheduledDesc:
      "最近の変更は待機期間後に自動同期されます。今すぐ反映するには「今すぐ更新」を押してください。",
    mirrorNoticeRunNow: "今すぐ更新",
    mirrorNoticeStaleTitle: "静的ページキャッシュの更新が必要",
    mirrorNoticeStaleDesc:
      "前回の同期が未完了か、未反映のサイト全体変更があります。整合性を保つため更新を実行してください。",
    mirrorSection: "静的ページキャッシュ",
    r2CacheSection: "キャッシュポリシー",
    r2CacheSectionDesc:
      "R2 上の静的 HTML ページおよびメディアオブジェクトの Cache-Control ヘッダーを設定します。HTML ページは既定で max-age なし（no-cache）です。保存するとバックグラウンドで自動的に静的キャッシュの更新が予約されます。",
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
      "公開ページを静的 HTML として Cloudflare R2 に事前生成し、静的サイト並みの速度で配信します。記事の投稿・編集では対象ページとホームを即時更新し、アーカイブやフィードはまとめて更新します。テーマやサイト設定の変更時もバックグラウンドで自動更新され、いつでも即時実行できます。",
    mirrorSyncedPages: "{{count}} ページキャッシュ済み",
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
