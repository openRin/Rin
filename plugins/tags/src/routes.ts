import { PUBLIC_ENTRY_LISTED_SQL } from "@openrin/blog-core";
import type { TagDTO } from "@openrin/blog-core/contracts";
import { Router } from "@openrin/contracts/router";
import { SETTING_KEYS } from "@openrin/core";
import { normalizeLocaleTag } from "@openrin/i18n/routing";
import type { ServerEnv } from "@openrin/server";
import { safeJsonParse } from "@openrin/server/utils";

interface I18nSettingShape {
  defaultLocale?: string;
  showUntranslatedInList?: boolean;
}

export function createTagsRoutes() {
  const tagsRouter = new Router<ServerEnv>();

  tagsRouter.get("/", async (c) => {
    const rawDb = c.get("rawDb");
    const explicitLocale = normalizeLocaleTag(c.req.query("locale"));

    const allTagsSql = `SELECT tg.id, tg.slug, tg.name, COUNT(DISTINCT et.entry_id) AS count FROM tags tg INNER JOIN entry_tags et ON et.tag_id = tg.id INNER JOIN entries e ON e.id = et.entry_id WHERE e.type = 'post' AND ${PUBLIC_ENTRY_LISTED_SQL} AND EXISTS (SELECT 1 FROM entry_translations t WHERE t.entry_id = e.id) GROUP BY tg.id, tg.slug, tg.name ORDER BY count DESC, tg.name ASC`;

    let rows: TagDTO[] = [];

    if (!explicitLocale) {
      const res = await rawDb.prepare(allTagsSql).all<TagDTO>();
      rows = res.results ?? [];
    } else {
      const localeTagsSql = `SELECT tg.id, tg.slug, tg.name, COUNT(DISTINCT et.entry_id) AS count FROM tags tg INNER JOIN entry_tags et ON et.tag_id = tg.id INNER JOIN entries e ON e.id = et.entry_id WHERE e.type = 'post' AND ${PUBLIC_ENTRY_LISTED_SQL} AND EXISTS (SELECT 1 FROM entry_translations t WHERE t.entry_id = e.id AND t.locale = ?) GROUP BY tg.id, tg.slug, tg.name ORDER BY count DESC, tg.name ASC`;
      const [cfgRes, allRes, localeRes] = await rawDb.batch([
        rawDb
          .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
          .bind(SETTING_KEYS.I18N_CONFIG),
        rawDb.prepare(allTagsSql),
        rawDb.prepare(localeTagsSql).bind(explicitLocale),
      ]);
      const cfgRow = (cfgRes?.results?.[0] ?? null) as { value_json?: string } | null;
      const cfg = safeJsonParse<I18nSettingShape>(cfgRow?.value_json, {});
      const defaultLocale = cfg.defaultLocale ?? "zh-CN";
      const showUntranslated = Boolean(cfg.showUntranslatedInList);
      const useLocaleOnly = !showUntranslated && explicitLocale !== defaultLocale;
      rows = ((useLocaleOnly ? localeRes?.results : allRes?.results) ?? []) as TagDTO[];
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
