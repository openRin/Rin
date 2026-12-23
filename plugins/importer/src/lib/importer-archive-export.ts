import { Buffer } from "node:buffer";
import { isMissingTableError, SETTING_KEYS } from "@openrin/core";
import { batchInChunks, type RinDatabase, sql, type TableRow } from "@openrin/db";
import type { ServerEnv } from "@openrin/server";
import { safeJsonParse } from "@openrin/server/utils";
import {
  buildFeedMarkdownFile,
  buildMomentMarkdownFile,
  createRinArchiveZipStream,
  type RinArchiveComment,
  type RinArchiveMoment,
  type RinArchiveStreamWriter,
} from "./archive.ts";
import { allocateUniqueFolderName } from "./archive-yaml.ts";
import { createImageExporter } from "./importer-archive-media.ts";

async function optionalRows<T>(statement: D1PreparedStatement): Promise<T[]> {
  try {
    return (await statement.all<T>()).results ?? [];
  } catch (error) {
    if (isMissingTableError(error)) return [];
    throw error;
  }
}

async function readExportData(db: RinDatabase) {
  const required = [
    db.prepare("SELECT id, username, display_name FROM users"),
    db
      .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
      .bind(SETTING_KEYS.STORAGE_S3),
  ];
  const optional = [
    db.prepare("SELECT * FROM entries ORDER BY id"),
    db.prepare("SELECT et.entry_id, t.name FROM entry_tags et JOIN tags t ON et.tag_id = t.id"),
    db.prepare("SELECT * FROM comments ORDER BY id"),
    db.prepare("SELECT * FROM friends ORDER BY sort_order, id"),
    db.prepare("SELECT key, url, mime_type, storage_backend FROM media_assets"),
  ];

  let rows: unknown[][];
  try {
    rows = (await db.batch([...required, ...optional])).map((result) => result.results ?? []);
  } catch (error) {
    if (!isMissingTableError(error)) throw error;
    // A disabled plugin can remove a whole table. Only the optional reads may be absent.
    const core = await db.batch(required);
    rows = [
      ...core.map((result) => result.results ?? []),
      ...(await Promise.all(optional.map(optionalRows))),
    ];
  }
  const [users, settings, entries, tags, comments, friends, assets] = rows;
  return {
    users: users as Pick<TableRow<"users">, "id" | "username" | "display_name">[],
    rawS3Json: (settings?.[0] as { value_json: string } | undefined)?.value_json,
    entries: entries as TableRow<"entries">[],
    tags: tags as { entry_id: number; name: string }[],
    comments: comments as TableRow<"comments">[],
    friends: friends as TableRow<"friends">[],
    assets: assets as Parameters<typeof createImageExporter>[2],
  };
}

type ExportData = Awaited<ReturnType<typeof readExportData>>;
type WriteImages = ReturnType<typeof createImageExporter>;

function exportComments({ users, entries, comments }: ExportData): RinArchiveComment[] {
  const userById = new Map(users.map((user) => [user.id, user]));
  const slugById = new Map(entries.map((entry) => [entry.id, entry.slug]));
  return comments.map((comment) => {
    const author = comment.user_id ? userById.get(comment.user_id) : undefined;
    return {
      id: comment.id,
      feedId: comment.entry_id,
      entrySlug: slugById.get(comment.entry_id) ?? null,
      parentId: comment.parent_id,
      authorUsername: author?.username ?? null,
      content: comment.content,
      guestName: comment.guest_name || author?.display_name || "",
      guestEmail: comment.guest_email,
      guestWebsite: comment.guest_website,
      approved: comment.status === "approved",
      status: comment.status as RinArchiveComment["status"],
      createdAt: comment.created_at,
    };
  });
}

function writeMarkdown(
  writer: RinArchiveStreamWriter,
  directory: string,
  body: string,
  locale?: string,
) {
  const filename = locale ? `index.${locale}.md` : "index.md";
  return writer.writeDeflate(`${directory}/${filename}`, Buffer.from(body));
}

async function writeEntries(
  db: RinDatabase,
  writer: RinArchiveStreamWriter,
  writeImages: WriteImages,
  { entries, tags }: ExportData,
) {
  const used = { post: new Set<string>(), page: new Set<string>() };
  const tagsByEntry = Map.groupBy(tags, (tag) => tag.entry_id);
  type Translation = Pick<
    TableRow<"entry_translations">,
    "entry_id" | "locale" | "title" | "summary" | "ai_summary" | "content_md"
  >;
  const rows = await batchInChunks<number, Translation>(
    db,
    entries.map((entry) => entry.id),
    (ids) => sql`SELECT entry_id, locale, title, summary, ai_summary, content_md
      FROM entry_translations WHERE entry_id IN ${sql.in(ids)}
      ORDER BY entry_id, sort_order, id`,
    { chunkSize: 40, batchSize: 50 },
  );
  const byEntry = Map.groupBy(rows, (row) => row.entry_id);

  for (const entry of entries) {
    const type = entry.type === "page" ? "page" : "post";
    const folder = allocateUniqueFolderName(entry.slug, String(entry.id), used[type]);
    const directory = `${type}s/${folder}`;
    const translations = byEntry.get(entry.id) ?? [];
    const { bodies, rewrite } = await writeImages(
      directory,
      translations.map((row) => row.content_md),
      [],
      entry.cover_image,
    );
    const metadata = {
      id: entry.id,
      type,
      slug: entry.slug,
      status: entry.status,
      listed: Boolean(entry.listed),
      pinned: Boolean(entry.pinned),
      cover: entry.cover_image ? rewrite(entry.cover_image) : null,
      tags: tagsByEntry.get(entry.id)?.map((tag) => tag.name),
      createdAt: entry.created_at,
      updatedAt: entry.updated_at,
      publishedAt: entry.published_at,
    } as const;
    for (const [sortOrder, translation] of translations.entries()) {
      const { locale, title, summary, ai_summary } = translation;
      const markdown = buildFeedMarkdownFile(
        { ...metadata, locale, title, summary, aiSummary: ai_summary, sortOrder },
        bodies[sortOrder]!,
      );
      await writeMarkdown(writer, directory, markdown, sortOrder === 0 ? undefined : locale);
    }
  }
}

function momentMetadata(moment: TableRow<"moments">) {
  const media = safeJsonParse<unknown>(moment.media_json, null);
  const translations = safeJsonParse<RinArchiveMoment["translations"]>(
    moment.translations_json,
    undefined,
  );
  const validMedia = Array.isArray(media) && media.every((url) => typeof url === "string");
  const validTranslations =
    translations && typeof translations === "object" && !Array.isArray(translations);
  if (!validMedia || !validTranslations) {
    console.warn(`Archive export omitted malformed metadata for moment ${moment.id}`);
  }
  const localized = Object.entries(validTranslations ? translations : {}).filter(
    ([, value]) => typeof value?.contentMd === "string" && value.contentMd,
  );
  return { media: validMedia ? media : [], localized };
}

async function writeMoments(
  db: RinDatabase,
  writer: RinArchiveStreamWriter,
  writeImages: WriteImages,
) {
  let lastId = 0;
  while (true) {
    const moments = await optionalRows<TableRow<"moments">>(
      db
        .prepare(`SELECT id, content_md, media_json, translations_json, created_at, updated_at
        FROM moments WHERE id > ? ORDER BY id LIMIT 100`)
        .bind(lastId),
    );
    for (const moment of moments) {
      const { id, content_md, created_at, updated_at } = moment;
      const directory = `moments/${String(id).padStart(4, "0")}`;
      const { media, localized } = momentMetadata(moment);
      const { bodies, rewrite } = await writeImages(
        directory,
        [content_md, ...localized.map(([, value]) => value.contentMd)],
        media,
      );
      const primary = buildMomentMarkdownFile(
        { id, media: media.map(rewrite), createdAt: created_at, updatedAt: updated_at },
        bodies[0]!,
      );
      await writeMarkdown(writer, directory, primary);
      for (const [index, [locale]] of localized.entries()) {
        const markdown = buildMomentMarkdownFile({ id, locale }, bodies[index + 1]!);
        await writeMarkdown(writer, directory, markdown, locale);
      }
      lastId = id;
    }
    if (moments.length < 100) return;
  }
}

export async function exportRinArchiveStream(db: RinDatabase, env: ServerEnv["Bindings"]) {
  const data = await readExportData(db);
  return createRinArchiveZipStream(async (writer) => {
    const writeImages = createImageExporter(writer, env, data.assets, data.rawS3Json);
    const writeJson = (file: string, value: unknown) =>
      writer.writeDeflate(file, Buffer.from(JSON.stringify(value)));
    await writeJson("manifest.json", {
      version: "rin-export-v2",
      source: "next",
      exportedAt: new Date().toISOString(),
    });
    await writeJson("comments.json", exportComments(data));
    await writeEntries(db, writer, writeImages, data);
    await writeMoments(db, writer, writeImages);

    const avatars = data.friends.map((friend) => friend.avatar_url?.trim()).filter(Boolean);
    const { rewrite } = await writeImages("friends", [], avatars);
    const friends = data.friends.map((friend) => ({
      id: friend.id,
      name: friend.name,
      desc: friend.description,
      avatar: rewrite(friend.avatar_url || ""),
      url: friend.site_url,
      rssUrl: friend.rss_url,
      accepted: friend.status === "approved",
      status: friend.status,
      health: friend.health_status,
      sortOrder: friend.sort_order,
      createdAt: friend.created_at,
    }));
    await writeJson("friends.json", friends);
    writer.close();
  });
}

export async function exportRinArchiveZip(db: RinDatabase, env: ServerEnv["Bindings"]) {
  const stream = await exportRinArchiveStream(db, env);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
