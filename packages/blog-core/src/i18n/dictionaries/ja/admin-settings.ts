export const blogAdminSettings = {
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
    entriesReadingSection: "表示と閲覧",
    siteFooterRaw: "カスタムフッター（Markdown / HTML、最大 128 KB）",
    siteFooterRawPlaceholder:
      "Markdown と生の HTML/CSS/JS に対応（最大 128 KB）。例：[プライバシー](/privacy)",
    pageSize: "1ページの記事数",
    showUntranslated: "他言語フィードに未翻訳の記事を含める",
    rewriteMediaUrls: "既存メディア URL を同期",
    rewriteMediaUrlsQueued: "既存メディアと記事 URL を更新するバックグラウンドタスクを登録しました",
    rewriteMediaUrlsRunning: "既存メディア URL をバックグラウンドで同期中（{{count}} 件更新）...",
    rewriteMediaUrlsRunningHint:
      "Queue で分割実行中です。完了するとページキャッシュが自動更新されます",
    rewriteMediaUrlsCompleted: "既存メディア URL の同期が完了しました（{{count}} 件更新）",
    rewriteMediaUrlsNoChanges: "既存メディア URL はすべて最新です",
    rewriteMediaUrlsFailed: "既存メディア URL の同期に失敗しました: {{error}}",
    commentsRequireApproval: "新しいコメントに承認を必須とする",
    friendsAutoAccept: "リンク申請を自動承認する",
  },
  adminConfirm: {
    deleteEntryTitle: "コンテンツを削除",
    deleteEntryDesc: "「{{title}}」を削除してもよろしいですか？この操作は取り消せません。",
    batchDeleteEntriesTitle: "コンテンツを一括削除",
    batchDeleteEntriesDesc:
      "選択した {{count}} 件のコンテンツを完全に削除しますか？この操作は取り消せません。",
    deleteCommentTitle: "コメントを削除",
    deleteCommentDesc:
      "{{author}} のコメントを削除してもよろしいですか？この操作は取り消せません。",
    rejectCommentTitle: "コメントを却下",
    rejectCommentDesc: "{{author}} のコメントを却下しますか？公開ページには表示されなくなります。",
    batchRejectCommentsTitle: "コメントを一括却下",
    batchRejectCommentsDesc:
      "選択した {{count}} 件のコメントを却下しますか？公開ページには表示されなくなります。",
    batchDeleteCommentsTitle: "コメントを一括削除",
    batchDeleteCommentsDesc:
      "選択した {{count}} 件のコメントを完全に削除しますか？この操作は取り消せません。",
    deleteFriendTitle: "相互リンクを削除",
    deleteFriendDesc: "「{{name}}」を削除してもよろしいですか？この操作は取り消せません。",
    rejectFriendTitle: "相互リンクを却下",
    rejectFriendDesc: "「{{name}}」の相互リンク申請を却下しますか？",
    batchRejectFriendsTitle: "相互リンクを一括却下",
    batchRejectFriendsDesc:
      "選択した {{count}} 件の相互リンクを却下しますか？公開ページには表示されなくなります。",
    batchDeleteFriendsTitle: "相互リンクを一括削除",
    batchDeleteFriendsDesc:
      "選択した {{count}} 件の相互リンクを完全に削除しますか？この操作は取り消せません。",
    deleteMomentTitle: "つぶやきを削除",
    deleteMomentDesc: "このつぶやきを削除してもよろしいですか？この操作は取り消せません。",
    batchDeleteMomentsTitle: "つぶやきを一括削除",
    batchDeleteMomentsDesc:
      "選択した {{count}} 件のつぶやきを完全に削除しますか？この操作は取り消せません。",
    deleteMediaTitle: "メディアを削除",
    deleteMediaDesc:
      "「{{key}}」を削除してもよろしいですか？参照している記事の画像が表示されなくなります。",
    deleteMediaInUseDesc:
      "「{{key}}」は現在 {{count}} 件で使用されています！削除すると記事やページ内の画像が表示されなくなります。続行しますか？",
    batchDeleteMediaTitle: "メディアを一括削除",
    batchDeleteMediaDesc:
      "選択した {{count}} 件のメディア（合計 {{size}}）を完全に削除しますか？ストレージからも削除され、取り消せません。",
    batchDeleteMediaInUseDesc:
      "選択した {{count}} 件のメディア（合計 {{size}}）のうち {{inUse}} 件が現在使用中です！削除すると記事やページ内の画像が表示されなくなります。続行しますか？",
    cleanupMediaTitle: "未使用メディアを一括削除",
    cleanupMediaDesc:
      "参照されていない {{count}} 件のメディア（合計 {{size}}）を完全に削除しますか？ストレージからも削除され、取り消せません。",
    removeLocaleTitle: "言語バージョンを削除",
    removeLocaleDesc: "現在編集中の「{{locale}}」バージョンを削除しますか？",
    removeCurrentLocale: "現在の言語を削除 ({{locale}})",
  },
} as const;
