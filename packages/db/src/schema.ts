import { relations, sql } from "drizzle-orm";
import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

const timestampText = () =>
  text("created_at").default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`).notNull();

const updatedAtText = () =>
  text("updated_at").default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`).notNull();

export const users = sqliteTable(
  "users",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    username: text("username").notNull(),
    displayName: text("display_name").notNull(),
    email: text("email"),
    avatarUrl: text("avatar_url"),
    passwordHash: text("password_hash"),
    role: text("role", { enum: ["admin", "author", "member"] })
      .default("member")
      .notNull(),
    status: text("status", { enum: ["active", "disabled"] })
      .default("active")
      .notNull(),
    createdAt: timestampText(),
    updatedAt: updatedAtText(),
  },
  (table) => [
    uniqueIndex("users_username_unique").on(table.username),
    index("users_role_status_idx").on(table.role, table.status),
  ],
);

export const oauthAccounts = sqliteTable(
  "oauth_accounts",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("user_id")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),
    provider: text("provider").notNull(),
    providerUserId: text("provider_user_id").notNull(),
    accessTokenEnc: text("access_token_enc"),
    createdAt: timestampText(),
  },
  (table) => [
    uniqueIndex("oauth_provider_uid_unique").on(table.provider, table.providerUserId),
    index("oauth_user_id_idx").on(table.userId),
  ],
);

export const sessions = sqliteTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    userId: integer("user_id")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),
    tokenHash: text("token_hash").notNull(),
    refreshTokenHash: text("refresh_token_hash"),
    mode: text("mode", { enum: ["cookie", "token"] })
      .default("cookie")
      .notNull(),
    userAgent: text("user_agent").default("").notNull(),
    ipAddress: text("ip_address").default("").notNull(),
    expiresAt: text("expires_at").notNull(),
    revokedAt: text("revoked_at"),
    createdAt: timestampText(),
  },
  (table) => [
    uniqueIndex("sessions_token_hash_unique").on(table.tokenHash),
    index("sessions_refresh_hash_idx").on(table.refreshTokenHash),
    index("sessions_user_id_idx").on(table.userId),
  ],
);

export const apiTokens = sqliteTable(
  "api_tokens",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("user_id")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),
    name: text("name").notNull(),
    tokenHash: text("token_hash").notNull(),
    prefix: text("prefix").notNull(),
    scopesJson: text("scopes_json").default('["*"]').notNull(),
    lastUsedAt: text("last_used_at"),
    expiresAt: text("expires_at"),
    createdAt: timestampText(),
  },
  (table) => [
    uniqueIndex("api_tokens_hash_unique").on(table.tokenHash),
    index("api_tokens_user_id_idx").on(table.userId),
  ],
);

export const entries = sqliteTable(
  "entries",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    slug: text("slug").notNull(),
    type: text("type", { enum: ["post", "page"] })
      .default("post")
      .notNull(),
    status: text("status", { enum: ["draft", "published", "archived"] })
      .default("draft")
      .notNull(),
    authorId: integer("author_id")
      .references(() => users.id, { onDelete: "restrict" })
      .notNull(),
    coverImage: text("cover_image"),
    pinned: integer("pinned", { mode: "boolean" }).default(false).notNull(),
    listed: integer("listed", { mode: "boolean" }).default(true).notNull(),
    publishedAt: text("published_at"),
    createdAt: timestampText(),
    updatedAt: updatedAtText(),
  },
  (table) => [
    uniqueIndex("entries_slug_unique").on(table.slug),
    index("entries_feed_idx").on(
      table.type,
      table.status,
      table.listed,
      table.pinned,
      table.publishedAt,
    ),
    index("entries_author_idx").on(table.authorId),
  ],
);

export const entryTranslations = sqliteTable(
  "entry_translations",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    entryId: integer("entry_id")
      .references(() => entries.id, { onDelete: "cascade" })
      .notNull(),
    locale: text("locale").notNull(),
    title: text("title").notNull(),
    summary: text("summary").default("").notNull(),
    aiSummary: text("ai_summary"),
    contentMd: text("content_md").default("").notNull(),
    renderedHtml: text("rendered_html").default("").notNull(),
    tocJson: text("toc_json").default("[]").notNull(),
    featuresJson: text("features_json")
      .default('{"hasCode":false,"hasMath":false,"hasMermaid":false,"hasImages":false}')
      .notNull(),
    renderVersion: integer("render_version").default(1).notNull(),
    renderMode: text("render_mode", { enum: ["browser-full", "edge-fallback"] })
      .default("edge-fallback")
      .notNull(),
    plainText: text("plain_text").default("").notNull(),
    sortOrder: integer("sort_order").default(0).notNull(),
    updatedAt: updatedAtText(),
  },
  (table) => [
    uniqueIndex("entry_translations_entry_locale_unique").on(table.entryId, table.locale),
    index("entry_translations_locale_idx").on(table.locale),
  ],
);

export const tags = sqliteTable(
  "tags",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    createdAt: timestampText(),
  },
  (table) => [uniqueIndex("tags_slug_unique").on(table.slug)],
);

export const entryTags = sqliteTable(
  "entry_tags",
  {
    entryId: integer("entry_id")
      .references(() => entries.id, { onDelete: "cascade" })
      .notNull(),
    tagId: integer("tag_id")
      .references(() => tags.id, { onDelete: "cascade" })
      .notNull(),
    createdAt: timestampText(),
  },
  (table) => [
    primaryKey({ columns: [table.entryId, table.tagId] }),
    index("entry_tags_tag_idx").on(table.tagId, table.entryId),
  ],
);

export const comments = sqliteTable(
  "comments",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    entryId: integer("entry_id")
      .references(() => entries.id, { onDelete: "cascade" })
      .notNull(),
    userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
    parentId: integer("parent_id"),
    guestName: text("guest_name").default("").notNull(),
    guestEmail: text("guest_email").default("").notNull(),
    guestWebsite: text("guest_website").default("").notNull(),
    content: text("content").notNull(),
    status: text("status", { enum: ["pending", "approved", "rejected"] })
      .default("approved")
      .notNull(),
    createdAt: timestampText(),
    updatedAt: updatedAtText(),
  },
  (table) => [index("comments_entry_status_idx").on(table.entryId, table.status, table.createdAt)],
);

export const moments = sqliteTable(
  "moments",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    authorId: integer("author_id")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),
    contentMd: text("content_md").notNull(),
    renderedHtml: text("rendered_html").notNull(),
    mediaJson: text("media_json").default("[]").notNull(),
    translationsJson: text("translations_json").default("{}").notNull(),
    createdAt: timestampText(),
    updatedAt: updatedAtText(),
  },
  (table) => [index("moments_created_at_idx").on(table.createdAt)],
);

export const friends = sqliteTable(
  "friends",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    name: text("name").notNull(),
    description: text("description").default("").notNull(),
    avatarUrl: text("avatar_url").notNull(),
    siteUrl: text("site_url").notNull(),
    rssUrl: text("rss_url"),
    userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
    status: text("status", { enum: ["pending", "approved", "rejected"] })
      .default("pending")
      .notNull(),
    healthStatus: text("health_status").default("unknown").notNull(),
    lastCheckedAt: text("last_checked_at"),
    sortOrder: integer("sort_order").default(0).notNull(),
    createdAt: timestampText(),
    updatedAt: updatedAtText(),
  },
  (table) => [index("friends_status_order_idx").on(table.status, table.sortOrder, table.createdAt)],
);

export const entryStats = sqliteTable("entry_stats", {
  entryId: integer("entry_id")
    .primaryKey()
    .references(() => entries.id, { onDelete: "cascade" }),
  pv: integer("pv").default(0).notNull(),
  hllData: text("hll_data").default("").notNull(),
  updatedAt: updatedAtText(),
});

export const mediaAssets = sqliteTable(
  "media_assets",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    key: text("key").notNull(),
    url: text("url").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    storageBackend: text("storage_backend", { enum: ["r2", "s3"] }).notNull(),
    uploaderId: integer("uploader_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestampText(),
  },
  (table) => [
    uniqueIndex("media_assets_key_unique").on(table.key),
    index("media_assets_uploader_idx").on(table.uploaderId),
  ],
);

export const siteSettings = sqliteTable("site_settings", {
  key: text("key").primaryKey(),
  valueJson: text("value_json").notNull(),
  isPublic: integer("is_public", { mode: "boolean" }).default(false).notNull(),
  updatedAt: updatedAtText(),
});

export const usersRelations = relations(users, ({ many }) => ({
  entries: many(entries),
  sessions: many(sessions),
  apiTokens: many(apiTokens),
  oauthAccounts: many(oauthAccounts),
}));

export const entriesRelations = relations(entries, ({ one, many }) => ({
  author: one(users, {
    fields: [entries.authorId],
    references: [users.id],
  }),
  translations: many(entryTranslations),
  tags: many(entryTags),
  comments: many(comments),
  stats: one(entryStats, {
    fields: [entries.id],
    references: [entryStats.entryId],
  }),
}));

export const entryTranslationsRelations = relations(entryTranslations, ({ one }) => ({
  entry: one(entries, {
    fields: [entryTranslations.entryId],
    references: [entries.id],
  }),
}));

export const tagsRelations = relations(tags, ({ many }) => ({
  entries: many(entryTags),
}));

export const entryTagsRelations = relations(entryTags, ({ one }) => ({
  entry: one(entries, {
    fields: [entryTags.entryId],
    references: [entries.id],
  }),
  tag: one(tags, {
    fields: [entryTags.tagId],
    references: [tags.id],
  }),
}));
