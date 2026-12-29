import { chunkArray } from "@openrin/db";
import type { AdminResourceSpec } from "@openrin/edge-core/resources";

const FRIEND_STATUS_LABELS = {
  approved: { en: "Approved", "zh-CN": "已通过", "zh-TW": "已通過", ja: "承認済み" },
  pending: { en: "Pending", "zh-CN": "待审核", "zh-TW": "待審核", ja: "承認待ち" },
  rejected: { en: "Rejected", "zh-CN": "已拒绝", "zh-TW": "已拒絕", ja: "拒否" },
} as const;

const FRIEND_STATUS_OPTIONS = (["approved", "pending", "rejected"] as const).map((value) => ({
  value,
  label: FRIEND_STATUS_LABELS[value].en,
  i18n: FRIEND_STATUS_LABELS[value],
}));

const makeStatusAction = (
  id: "approve" | "reject",
  status: "approved" | "rejected",
  i18n: { en: string; "zh-CN": string; "zh-TW": string; ja: string },
  tone?: "danger",
) => ({
  id,
  label: i18n.en,
  i18n,
  scope: "both" as const,
  ...(tone ? { tone } : {}),
  invalidateTags: ["friends:list"],
  async handler({
    ids,
    db,
  }: {
    ids: readonly (string | number)[];
    db: { exec: (sql: string, params?: readonly unknown[]) => Promise<unknown> };
  }) {
    if (ids.length === 0) return { updated: 0 };
    for (const chunk of chunkArray(ids, 80)) {
      await db.exec(
        `UPDATE friends SET status = '${status}' WHERE id IN (${chunk.map(() => "?").join(", ")})`,
        chunk,
      );
    }
    return { updated: ids.length };
  },
});

export const friendsLinksResourceSpec: AdminResourceSpec = {
  id: "links",
  label: "Friends",
  i18n: { en: "Friends", "zh-CN": "友链", "zh-TW": "友鏈", ja: "リンク" },
  icon: "heart-handshake",
  navOrder: 45,
  permission: "site:manage",
  source: {
    kind: "d1-table",
    table: "friends",
    defaultSort: { field: "sort_order", dir: "asc" },
  },
  columns: [
    {
      key: "name",
      label: "Name",
      i18n: { en: "Name", "zh-CN": "名称", "zh-TW": "名稱", ja: "名前" },
      searchable: true,
      sortable: true,
    },
    {
      key: "site_url",
      label: "URL",
      i18n: { en: "URL", "zh-CN": "站点地址", "zh-TW": "站點網址", ja: "サイト URL" },
      type: "url",
      searchable: true,
    },
    {
      key: "status",
      label: "Status",
      i18n: { en: "Status", "zh-CN": "状态", "zh-TW": "狀態", ja: "ステータス" },
      type: "badge",
      badgeTones: { approved: "success", pending: "warning", rejected: "danger" },
      badgeLabels: FRIEND_STATUS_LABELS,
    },
    {
      key: "health_status",
      label: "Health",
      i18n: { en: "Health", "zh-CN": "连通性", "zh-TW": "連線狀態", ja: "疎通状態" },
      type: "badge",
      badgeTones: { ok: "success", unknown: "muted", error: "danger" },
      badgeLabels: {
        ok: { en: "Online", "zh-CN": "可访问", "zh-TW": "可存取", ja: "正常" },
        unknown: { en: "Unchecked", "zh-CN": "未检测", "zh-TW": "未檢查", ja: "未確認" },
        error: { en: "Error", "zh-CN": "异常", "zh-TW": "異常", ja: "エラー" },
      },
    },
  ],
  filters: [
    {
      key: "status",
      label: "Status",
      i18n: { en: "Status", "zh-CN": "状态", "zh-TW": "狀態", ja: "ステータス" },
      options: FRIEND_STATUS_OPTIONS,
    },
  ],
  form: {
    fields: [
      {
        key: "name",
        label: "Name",
        i18n: { "zh-CN": { label: "名称" }, "zh-TW": { label: "名稱" }, ja: { label: "名前" } },
        type: "string",
        required: true,
      },
      {
        key: "description",
        label: "Description",
        i18n: { "zh-CN": { label: "简介" }, "zh-TW": { label: "簡介" }, ja: { label: "説明" } },
        type: "textarea",
      },
      {
        key: "avatar_url",
        label: "Avatar URL",
        i18n: {
          "zh-CN": { label: "头像地址" },
          "zh-TW": { label: "頭像網址" },
          ja: { label: "アバター URL" },
        },
        type: "string",
        required: true,
      },
      {
        key: "site_url",
        label: "Site URL",
        i18n: {
          "zh-CN": { label: "站点地址" },
          "zh-TW": { label: "站點網址" },
          ja: { label: "サイト URL" },
        },
        type: "url",
        required: true,
      },
      {
        key: "rss_url",
        label: "RSS URL",
        i18n: {
          "zh-CN": { label: "RSS 地址" },
          "zh-TW": { label: "RSS 網址" },
          ja: { label: "RSS URL" },
        },
        type: "url",
      },
      {
        key: "status",
        label: "Status",
        i18n: {
          "zh-CN": { label: "状态" },
          "zh-TW": { label: "狀態" },
          ja: { label: "ステータス" },
        },
        type: "select",
        defaultValue: "approved",
        options: FRIEND_STATUS_OPTIONS,
      },
      {
        key: "sort_order",
        label: "Sort Order",
        i18n: {
          "zh-CN": { label: "排序权重" },
          "zh-TW": { label: "排序權重" },
          ja: { label: "表示順" },
        },
        type: "number",
        defaultValue: 0,
      },
    ],
  },
  actions: [
    makeStatusAction("approve", "approved", {
      en: "Approve",
      "zh-CN": "通过",
      "zh-TW": "通過",
      ja: "承認",
    }),
    makeStatusAction(
      "reject",
      "rejected",
      { en: "Reject", "zh-CN": "拒绝", "zh-TW": "拒絕", ja: "却下" },
      "danger",
    ),
  ],
  invalidateTags: ["friends:list"],
};
