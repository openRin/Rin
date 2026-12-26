import { PUBLIC_ENTRY_LISTED_SQL } from "@openrin/blog-core";
import type { TagDTO } from "@openrin/blog-core/contracts";
import { Router } from "@openrin/contracts/router";
import { isMissingTableError, SETTING_KEYS } from "@openrin/core";
import { normalizeLocaleTag } from "@openrin/i18n/routing";
import type { ServerEnv } from "@openrin/server";

export function createTagsRoutes() {
  const tagsRouter = new Router<ServerEnv>();

  tagsRouter.get("/", async (c) => {
    const rawDb = c.get("rawDb");
    const explicitLocale = normalizeLocaleTag(c.req.query("locale"));

    let rows: TagDTO[] = [];

    try {
      if (!explicitLocale) {
        const allTagsSql = `SELECT tg.id, tg.slug, tg.name, COUNT(et.entry_id) AS count FROM tags tg INNER JOIN entry_tags et ON et.tag_id = tg.id INNER JOIN entries e ON e.id = et.entry_id WHERE e.type = 'post' AND ${PUBLIC_ENTRY_LISTED_SQL} AND EXISTS (SELECT 1 FROM entry_translations t WHERE t.entry_id = e.id) GROUP BY tg.id, tg.slug, tg.name ORDER BY count DESC, tg.name ASC`;
        const res = await rawDb.prepare(allTagsSql).all<TagDTO>();
        rows = res.results ?? [];
      } else {
        const gatedTagsSql = `WITH cfg AS (SELECT json_extract(value_json, '$.defaultLocale') AS default_loc, json_extract(value_json, '$.enabledLocales[0]') AS first_loc, json_extract(value_json, '$.showUntranslatedInList') AS show_untranslated FROM site_settings WHERE key = ? LIMIT 1), eff AS (SELECT CASE WHEN COALESCE((SELECT show_untranslated FROM cfg), 0) = 0 AND COALESCE((SELECT default_loc FROM cfg), (SELECT first_loc FROM cfg), 'zh-CN') != ? THEN ? ELSE NULL END AS strict_locale) SELECT tg.id, tg.slug, tg.name, COUNT(et.entry_id) AS count FROM tags tg INNER JOIN entry_tags et ON et.tag_id = tg.id INNER JOIN entries e ON e.id = et.entry_id WHERE e.type = 'post' AND ${PUBLIC_ENTRY_LISTED_SQL} AND EXISTS (SELECT 1 FROM entry_translations t WHERE t.entry_id = e.id AND ((SELECT strict_locale FROM eff) IS NULL OR t.locale = (SELECT strict_locale FROM eff))) GROUP BY tg.id, tg.slug, tg.name ORDER BY count DESC, tg.name ASC`;
        const res = await rawDb
          .prepare(gatedTagsSql)
          .bind(SETTING_KEYS.I18N_CONFIG, explicitLocale, explicitLocale)
          .all<TagDTO>();
        rows = res.results ?? [];
      }
    } catch (err) {
      if (!isMissingTableError(err)) throw err;
      rows = [];
    }

    const items: TagDTO[] = rows.map((r) => ({
      id: r.id,
      slug: r.slug,
      name: r.name,
      count: Number(r.count ?? 0),
    }));
    c.header("Cache-Control", "public, max-age=15, s-maxage=60, stale-while-revalidate=300");
    return c.json({ items });
  });

  return tagsRouter;
}
