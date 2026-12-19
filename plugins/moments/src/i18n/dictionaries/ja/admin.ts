export const momentsAdmin = {
  admin: {
    moments: "つぶやき",
  },
  adminMoments: {
    title: "つぶやき",
    newTitle: "新規つぶやき",
    placeholder: "Markdown で短いメモを書く...",
    publish: "投稿",
    update: "更新",
    empty: "つぶやきはまだありません",
    loadFailed: "読み込みに失敗しました",
    authFailed: "認証に失敗しました",
    saveFailed: "保存に失敗しました",
    batchDelete: "一括削除",
    batchDeleted: "{{count}} 件のつぶやきを削除しました",
    visitPage: "つぶやきを表示",
    prevPage: "前へ",
    nextPage: "次へ",
    pageInfo: "{{page}} / {{totalPages}} ページ",
  },
  adminConfirm: {
    deleteMomentTitle: "つぶやきを削除",
    deleteMomentDesc: "このつぶやきを削除してもよろしいですか？この操作は取り消せません。",
    batchDeleteMomentsTitle: "つぶやきを一括削除",
    batchDeleteMomentsDesc:
      "選択した {{count}} 件のつぶやきを完全に削除しますか？この操作は取り消せません。",
  },
} as const;
