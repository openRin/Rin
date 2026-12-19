export const entriesPublic = {
  nav: {
    archive: "アーカイブ",
  },
  entry: {
    readingTime: "約 {{minutes}} 分",
    publishedOn: "公開日",
    updatedOn: "更新日",
    pinned: "固定",
    untranslatedNotice:
      "この記事の {{requested}} 版はまだ翻訳されていません。{{resolved}} 版を表示しています。",
    emptyPosts: "公開された記事はまだありません。",
    aiSummaryTitle: "AI 要約",
    expandTable: "テーブルを全画面表示",
  },
  archive: {
    title: "アーカイブ",
    subtitle: "公開された記事一覧",
    empty: "アーカイブされた記事はまだありません。",
    postCount: "{{count}} 件",
  },
} as const;
