export const importerAdmin = {
  admin: {
    importer: "インポート",
  },
  adminImporter: {
    tabMarkdown: "Markdown",
    tabWordPress: "WordPress XML",
    tabRinArchive: "Rin バックアップ (.zip)",
    exportBackup: "バックアップ出力 (.zip)",
    selectScopes: "インポートする内容を選択",
    scopeEntries: "記事・ページ",
    scopeMoments: "つぶやき",
    scopeFriends: "リンク",
    scopeComments: "コメント",
    selectAtLeastOne: "インポートする項目を1つ以上選択してください",
    uploadDropHint: "クリックまたはドラッグ＆ドロップでファイルを選択",
    archiveHint:
      "Rin からエクスポートした .zip バックアップ（記事・画像・スラッグ・モーメント・コメント・リンク）に対応",
    archiveMissing: "先に .zip バックアップファイルを選択してください",
    mediaLine: "{{count}} 枚の画像をメディアストレージに取り込みました",
    filesReady: "{{count}} 件のファイル準備完了",
    mdPlaceholder: "---\ntitle: サンプル記事\nslug: example\ntags: [rin, blog]\n---\n本文...",
    wpPlaceholder: "WordPress WXR XML を貼り付け...",
    runImport: "インポート実行",
    importing: "インポート中...",
    completed: "インポート完了",
    summaryLine:
      "記事: {{entries}} · つぶやき: {{moments}} · リンク: {{friends}} · コメント: {{comments}} · スキップ: {{skipped}}",
    errorsPrefix: "エラー: ",
    importFailed: "インポートに失敗しました",
  },
} as const;
