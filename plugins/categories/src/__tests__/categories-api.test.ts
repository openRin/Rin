import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { CategoryDTO, EntrySummaryDTO } from "@openrin/blog-core/contracts";
import { createApiApp, getHostForApp, type RinEnv } from "@openrin/server";
import { createPublicMetaApp } from "@openrin/server/meta";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import {
  createMockTaskQueue,
  drainMockTaskQueue,
  TEST_BUILTIN_PLUGINS,
} from "../../../../tests/server/test-plugins.ts";
import { registerSitemapRoute } from "../../../entries/src/server/sitemap.ts";

const ROOT_MIGRATIONS = [
  "0000_init.sql",
  "0001_moment_translations.sql",
  "0002_entry_translation_order.sql",
  "0005_media_variants.sql",
  "0006_plugin_storage.sql",
  "0011_entry_password.sql",
  "0012_entry_pinned_at.sql",
  "0013_entries_discovery_perf_indexes.sql",
];

async function setupCategoriesApi() {
  const sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  for (const file of ROOT_MIGRATIONS) {
    sqlite.exec(readFileSync(resolve(import.meta.dir, `../../../../migrations/${file}`), "utf8"));
  }
  const queue = createMockTaskQueue();
  const env: RinEnv = {
    DB: createSqliteD1Mock(sqlite),
    TASK_QUEUE: queue.binding,
  };

  const api = createApiApp({
    plugins: TEST_BUILTIN_PLUGINS,
    themes: [
      {
        id: "classic",
        name: "Rin Classic",
        version: "1.0.0",
        description: "Default",
        settingsSchema: [],
      },
    ],
  });

  const meta = createPublicMetaApp({
    extraRoutes: [
      (app) => {
        app.use("*", async (c, next) => {
          const host = getHostForApp(api);
          if (host) {
            c.set("pluginHost", host);
          }
          await next();
        });
      },
      registerSitemapRoute,
    ],
  });

  const req = (path: string, init?: RequestInit) =>
    api.fetch(new Request(`https://rin.example${path}`, init), env);
  const reqMeta = (path: string, init?: RequestInit) =>
    meta.fetch(new Request(`https://rin.example${path}`, init), env);

  const setupRes = await req("/v1/setup", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      siteName: "Rin Test",
      siteDescription: "Edge blog",
      defaultLocale: "zh-CN",
      username: "admin",
      password: "Password123!",
      mode: "token",
    }),
  });
  expect(setupRes.status).toBe(201);
  const setupBody = (await setupRes.json()) as { accessToken: string };
  const authHeaders = {
    Authorization: `Bearer ${setupBody.accessToken}`,
    "Content-Type": "application/json",
  };

  return { sqlite, env, queue, req, reqMeta, authHeaders };
}

describe("@openrin/plugin-categories API", () => {
  test("disabled by default; entries work before enabling; enabling runs migration and powers full CRUD + cycle detection + reparenting + public aggregation + sitemap", async () => {
    const { req, reqMeta, authHeaders, queue, env } = await setupCategoriesApi();

    // 1. Disabled by default: /v1/categories returns 404 and entry creation works without category_id column
    expect((await req("/v1/categories")).status).toBe(404);

    const preEntryRes = await req("/v1/admin/entries", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        slug: "before-categories",
        type: "post",
        status: "published",
        listed: true,
        translations: [
          { locale: "zh-CN", title: "Before Categories", summary: "Pre", contentMd: "Hello" },
        ],
      }),
    });
    expect(preEntryRes.status).toBe(201);
    await drainMockTaskQueue(queue, env);

    // 2. Enable categories module and apply plugin migrations
    const toggleRes = await req("/v1/admin/modules", {
      method: "PATCH",
      headers: authHeaders,
      body: JSON.stringify({ modules: { categories: true } }),
    });
    expect(toggleRes.status).toBe(200);

    const migRes = await req("/v1/admin/migrations/apply", {
      method: "POST",
      headers: authHeaders,
    });
    expect(migRes.status).toBe(200);

    // 3. Create 3-level hierarchy: tech -> frontend -> vue, plus sibling backend
    const createCat = async (body: Record<string, unknown>) =>
      req("/v1/admin/categories", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify(body),
      });

    const techRes = await createCat({
      name: "Engineering",
      slug: "tech",
      description: "Engineering articles",
      sortOrder: 1,
    });
    expect(techRes.status).toBe(201);
    expect(techRes.headers.get("X-Rin-Cache-Scope")).toBe("full");
    const { category: tech } = (await techRes.json()) as { category: CategoryDTO };

    // Duplicate slug rejected with 409
    expect((await createCat({ name: "Dup", slug: "tech" })).status).toBe(409);

    // Invalid parent rejected with 400
    expect((await createCat({ name: "Bad Parent", parentId: 99999 })).status).toBe(400);

    const feRes = await createCat({
      name: "Frontend",
      parentId: tech.id,
      sortOrder: 1,
    });
    expect(feRes.status).toBe(201);
    const { category: fe } = (await feRes.json()) as { category: CategoryDTO };
    expect(fe.slug).toBe("frontend");

    const vueRes = await createCat({
      name: "Vue",
      slug: "vue",
      parentId: fe.id,
      sortOrder: 1,
    });
    expect(vueRes.status).toBe(201);
    const { category: vue } = (await vueRes.json()) as { category: CategoryDTO };

    // 4. Cycle detection on PUT: self-parent & descendant-parent rejected with 400
    const selfCycleRes = await req(`/v1/admin/categories/${tech.id}`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({ parentId: tech.id }),
    });
    expect(selfCycleRes.status).toBe(400);

    const descCycleRes = await req(`/v1/admin/categories/${tech.id}`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({ parentId: vue.id }),
    });
    expect(descCycleRes.status).toBe(400);

    // Valid update sets X-Rin-Cache-Scope: full
    const updateRes = await req(`/v1/admin/categories/${fe.id}`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({ description: "Web UI engineering" }),
    });
    expect(updateRes.status).toBe(200);
    expect(updateRes.headers.get("X-Rin-Cache-Scope")).toBe("full");

    // 5. Assign posts to tech, fe, vue, plus an unpublished draft in vue
    const createPost = async (slug: string, status: "published" | "draft", categoryId: number) => {
      const res = await req("/v1/admin/entries", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          slug,
          type: "post",
          status,
          listed: true,
          categoryId,
          translations: [{ locale: "zh-CN", title: slug, summary: slug, contentMd: slug }],
        }),
      });
      expect(res.status).toBe(201);
      return (await res.json()) as { id: number };
    };

    const pTech = await createPost("post-tech", "published", tech.id);
    const pFe = await createPost("post-fe", "published", fe.id);
    await createPost("post-vue", "published", vue.id);
    await createPost("post-vue-draft", "draft", vue.id);
    await drainMockTaskQueue(queue, env);

    // Admin detail returns categoryId & category
    const detailRes = await req(`/v1/admin/entries/${pFe.id}`, { headers: authHeaders });
    const detail = (await detailRes.json()) as {
      categoryId: number | null;
      category: { id: number; slug: string; name: string } | null;
    };
    expect(detail.categoryId).toBe(fe.id);
    expect(detail.category?.slug).toBe("frontend");

    // 6. Public GET /v1/categories returns aggregated published counts (excluding drafts)
    const pubListRes = await req("/v1/categories");
    expect(pubListRes.status).toBe(200);
    const pubList = (await pubListRes.json()) as { items: CategoryDTO[]; tree: CategoryDTO[] };
    expect(pubList.tree).toHaveLength(1);
    expect(pubList.tree[0]?.slug).toBe("tech");
    expect(pubList.tree[0]?.postCount).toBe(3); // pTech + pFe + post-vue (draft excluded!)
    expect(pubList.tree[0]?.children?.[0]?.postCount).toBe(2); // pFe + post-vue
    expect(pubList.tree[0]?.children?.[0]?.children?.[0]?.postCount).toBe(1); // post-vue

    // 7. Public GET /v1/categories/:slug returns breadcrumb, children & descendant posts
    const pubTechRes = await req("/v1/categories/tech");
    expect(pubTechRes.status).toBe(200);
    const pubTech = (await pubTechRes.json()) as {
      category: CategoryDTO;
      ancestors: Array<{ slug: string }>;
      children: CategoryDTO[];
      items: EntrySummaryDTO[];
      total: number;
    };
    expect(pubTech.ancestors).toEqual([]);
    expect(pubTech.children.map((c) => c.slug)).toEqual(["frontend"]);
    expect(pubTech.total).toBe(3);
    expect(pubTech.items.map((e) => e.slug).sort()).toEqual(["post-fe", "post-tech", "post-vue"]);

    const pubVueRes = await req("/v1/categories/vue");
    const pubVue = (await pubVueRes.json()) as {
      ancestors: Array<{ slug: string }>;
      items: EntrySummaryDTO[];
      total: number;
    };
    expect(pubVue.ancestors.map((a) => a.slug)).toEqual(["tech", "frontend"]);
    expect(pubVue.total).toBe(1);
    expect(pubVue.items[0]?.category?.slug).toBe("vue");

    expect((await req("/v1/categories/nonexistent")).status).toBe(404);

    // 8. Sitemap includes /categories and /categories/:slug
    const sitemapRes = await reqMeta("/sitemap.xml");
    expect(sitemapRes.status).toBe(200);
    const sitemapXml = await sitemapRes.text();
    expect(sitemapXml).toContain("https://rin.example/categories");
    expect(sitemapXml).toContain("https://rin.example/categories/tech");
    expect(sitemapXml).toContain("https://rin.example/categories/vue");

    // 9. Delete middle category (`fe`): unassigns `pFe` and reparents `vue` directly under `tech`
    const delRes = await req(`/v1/admin/categories/${fe.id}`, {
      method: "DELETE",
      headers: authHeaders,
    });
    expect(delRes.status).toBe(200);
    expect(delRes.headers.get("X-Rin-Cache-Scope")).toBe("full");

    const pFeAfter = (await (
      await req(`/v1/admin/entries/${pFe.id}`, { headers: authHeaders })
    ).json()) as { categoryId: number | null; category: unknown };
    expect(pFeAfter.categoryId).toBeNull();
    expect(pFeAfter.category).toBeNull();

    const pubAfterDel = (await (await req("/v1/categories/vue")).json()) as {
      category: CategoryDTO;
      ancestors: Array<{ slug: string }>;
    };
    expect(pubAfterDel.category.parentId).toBe(tech.id);
    expect(pubAfterDel.ancestors.map((a) => a.slug)).toEqual(["tech"]);

    // Tech post count is now 2 (pTech + post-vue); pFe became uncategorized
    const pubTechAfter = (await (await req("/v1/categories/tech")).json()) as {
      category: CategoryDTO;
      total: number;
    };
    expect(pubTechAfter.category.postCount).toBe(2);
    expect(pubTechAfter.total).toBe(2);

    // Verify pTech still belongs to tech
    const pTechAfter = (await (
      await req(`/v1/admin/entries/${pTech.id}`, { headers: authHeaders })
    ).json()) as { categoryId: number | null };
    expect(pTechAfter.categoryId).toBe(tech.id);
  });
});
