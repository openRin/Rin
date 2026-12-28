export const commentsAdmin = {
  admin: {
    comments: "コメント",
  },
  adminComments: {
    pending: "承認待ち",
    approved: "承認済み",
    rejected: "拒否",
    empty: "コメントはありません",
    onEntry: "対象記事: {{title}}",
    approve: "承認",
    reject: "拒否",
    loadFailed: "読み込みに失敗しました",
    selectedCount: "{{count}} 件選択中",
    selectComment: "{{author}} のコメントを選択",
    batchApprove: "一括承認",
    batchReject: "一括却下",
    batchDelete: "一括削除",
    batchApproved: "{{count}} 件のコメントを承認しました",
    batchRejected: "{{count}} 件のコメントを却下しました",
    batchDeleted: "{{count}} 件のコメントを削除しました",
    viewAll: "すべてのコメント",
    viewByEntry: "記事別に表示",
    backToEntries: "記事一覧へ",
    filterByEntry: "記事で絞り込み",
    allEntries: "すべての記事",
    editEntry: "記事を編集",
    viewEntry: "記事を表示",
    commentsCount: "{{count}} 件のコメント",
    pendingCount: "{{count}} 件の承認待ち",
    latestCommentAt: "最新コメント {{time}}",
    noCommentedEntries: "コメントのある記事はまだありません",
    viewEntryComments: "この記事のコメントをすべて表示",
    editTitle: "コメントを編集",
    contentLabel: "コメント内容",
    contentPlaceholder: "コメント内容を入力...",
    updated: "コメントを更新しました",
    previewImage: "添付画像 {{index}} をプレビュー",
    imagePreviewTitle: "コメント画像",
  },
  adminSettings: {
    commentsRequireApproval: "新しいコメントに承認を必須とする",
    commentsNotifyOnReply: "コメントに返信があったときに読者へメール通知する",
    commentsNotifyOnReplyDesc:
      "コメントに承認済みの返信が投稿された際、元の投稿者のメールアドレスへ通知を送信します（有効なメール通知チャネルが必要）。",
    commentsNotifyOnApproval: "承認待ちコメントが承認されたときに読者へメール通知する",
    commentsNotifyOnApprovalDesc:
      "管理者が承認待ちコメントを承認した際、投稿者のメールアドレスへ通知を送信します。",
    commentsCooldownSeconds: "コメントのクールダウン間隔（秒）",
    commentsCooldownSecondsDesc:
      "同じ訪問者による連続コメントの最小間隔（0 で無効、デフォルト 20 秒）。管理者は対象外です。",
    commentsGravatarEnabled: "ゲストコメントに Gravatar アバターを表示",
    commentsGravatarEnabledDesc:
      "訪問者のメールアドレスをサーバー側で MD5 ハッシュ化してアバター URL を生成し、元のメールアドレスを公開しません。",
    commentsGravatarBaseUrl: "Gravatar ミラーベース URL",
    commentsGravatarBaseUrlDesc:
      "https:// のみ対応。デフォルトは https://www.gravatar.com/avatar/。https://cravatar.cn/avatar/ や https://weavatar.com/avatar/ などのミラーも指定できます。",
    commentsImagesEnabled: "ゲストによるコメントへの画像添付を許可",
    commentsImagesEnabledDesc:
      "デフォルトは無効です。画像はブラウザ側で圧縮され、R2 メディアライブラリとは隔離された D1 に Base64 保存されます（合計 50 MB 上限・Cloudflare RATE_LIMITER エッジ制限対応）。",
    commentsImagesRequireApproval: "画像付きコメントに承認を必須とする",
    commentsImagesRequireApprovalDesc:
      "有効にすると、管理者以外の画像付きコメントは承認待ちになり、承認されるまで公開画像 URL は 404 を返します。",
    commentsImageMaxCount: "コメントあたりの最大画像数",
    commentsImageMaxCountDesc: "設定範囲: 1〜4 枚（デフォルト 2 枚）。",
    commentsImageMaxSizeKb: "圧縮後の画像サイズ上限（KB）",
    commentsImageMaxSizeKbDesc:
      "ブラウザ圧縮後およびサーバー側で検証されます。範囲: 32〜512 KB（デフォルト 200 KB）。",
    commentsRateLimiterMissingTitle: "Cloudflare RATE_LIMITER バインディングが未設定です",
    commentsRateLimiterMissingDesc:
      "Workers のメモリ内レート制限は無効であり、D1 での制限は読み書きを増幅します。wrangler.jsonc（またはダッシュボード）で Cloudflare RATE_LIMITER を設定してください：",
  },
  adminConfirm: {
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
  },
} as const;
