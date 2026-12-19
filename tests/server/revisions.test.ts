import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { AuthTokenResponse } from "@openrin/contracts";
import { createApiApp, type RinEnv } from "@openrin/server";
import type {
  RestoreRevisionResponseDTO,
  RevisionDetailDTO,
  RevisionListItemDTO,
} from "../../plugins/revisions/src/server/types.ts";
import { createSqliteD1Mock } from "./d1-mock.ts";
import { createMockTaskQueue, drainMockTaskQueue, TEST_BUILTIN_PLUGINS } from "./test-plugins.ts";

async function setupRevisionsEnv() {
  const sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  for (const file of [
    "0000_init.sql",
    "0001_moment_translations.sql",
    "0002_entry_translation_order.sql",
    "0005_media_variants.sql",
    "0012_entry_pinned_at.sql",
  ]) {
    sqlite.exec(readFileSync(resolve(import.meta.dir, `../../migrations/${file}`), "utf8"));
  }

  const mockQueue = createMockTaskQueue();
  const env: RinEnv = {
    DB: createSqliteD1Mock(sqlite),
    JWT_SECRET: "revisions-test-secret",
    TASK_QUEUE: mockQueue.binding,
  };

  const api = createApiApp({ plugins: TEST_BUILTIN_PLUGINS });
  const req = async (path: string, init?: RequestInit) => {
    const res = await api.fetch(new Request(`https://rin.example${path}`, init), env);
    if (mockQueue.messages.length > 0) {
      await drainMockTaskQueue(mockQueue, env);
    }
    return res;
  };

  const setupRes = await req("/v1/setup", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      siteName: "Revisions Test",
      defaultLocale: "zh-CN",
      username: "admin",
      password: "password123",
      displayName: "Site Admin",
      mode: "token",
    }),
  });
  expect(setupRes.status).toBe(201);
  const setupBody = (await setupRes.json()) as AuthTokenResponse;
  const adminHeaders = {
    Authorization: `Bearer ${setupBody.accessToken!}`,
    "Content-Type": "application/json",
  };

  return { sqlite, env, api, req, adminHeaders };
}

describe("@openrin/plugin-revisions full-stack integration", () => {
  test("stays disabled by default, enables cleanly with migration, snapshots on change, skips no-op saves, and isolates locales", async () => {
    const { req, adminHeaders } = await setupRevisionsEnv();

    const createRes = await req("/v1/admin/entries", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        slug: "rev-post",
        type: "post",
        status: "published",
        translations: [
          { locale: "zh-CN", title: "初始标题", summary: "初始摘要", contentMd: "# V1\n第一版" },
          { locale: "en", title: "Initial Title", summary: "Init sum", contentMd: "# V1\nFirst" },
        ],
      }),
    });
    expect(createRes.status).toBe(201);
    const { id: entryId } = (await createRes.json()) as { id: number };

    // Disabled by default -> endpoint is not mounted (404)
    const disabledRes = await req(`/v1/admin/entries/${entryId}/revisions`, {
      headers: adminHeaders,
    });
    expect(disabledRes.status).toBe(404);

    // Enable revisions via Modules API -> auto-applies migration
    const enableRes = await req("/v1/admin/modules", {
      method: "PATCH",
      headers: adminHeaders,
      body: JSON.stringify({ modules: { revisions: true } }),
    });
    expect(enableRes.status).toBe(200);

    // Initially empty
    const emptyRes = await req(`/v1/admin/entries/${entryId}/revisions?locale=zh-CN`, {
      headers: adminHeaders,
    });
    expect(emptyRes.status).toBe(200);
    expect(((await emptyRes.json()) as { items: RevisionListItemDTO[] }).items).toHaveLength(0);

    // No-op save -> 0 revisions
    const noopRes = await req(`/v1/admin/entries/${entryId}`, {
      method: "PUT",
      headers: adminHeaders,
      body: JSON.stringify({
        slug: "rev-post",
        type: "post",
        status: "published",
        translations: [
          { locale: "zh-CN", title: "初始标题", summary: "初始摘要", contentMd: "# V1\n第一版" },
          { locale: "en", title: "Initial Title", summary: "Init sum", contentMd: "# V1\nFirst" },
        ],
      }),
    });
    expect(noopRes.status).toBe(200);
    const afterNoop = (await (
      await req(`/v1/admin/entries/${entryId}/revisions`, { headers: adminHeaders })
    ).json()) as { items: RevisionListItemDTO[] };
    expect(afterNoop.items).toHaveLength(0);

    // Update only zh-CN -> snapshots zh-CN only
    const updateRes = await req(`/v1/admin/entries/${entryId}`, {
      method: "PUT",
      headers: adminHeaders,
      body: JSON.stringify({
        slug: "rev-post",
        type: "post",
        status: "published",
        translations: [
          {
            locale: "zh-CN",
            title: "第二版标题",
            summary: "第二版摘要",
            contentMd: "# V2\n第二版",
          },
          { locale: "en", title: "Initial Title", summary: "Init sum", contentMd: "# V1\nFirst" },
        ],
      }),
    });
    expect(updateRes.status).toBe(200);

    const zhList = (await (
      await req(`/v1/admin/entries/${entryId}/revisions?locale=zh-CN`, { headers: adminHeaders })
    ).json()) as { items: RevisionListItemDTO[] };
    expect(zhList.items).toHaveLength(1);
    expect(zhList.items[0]?.title).toBe("初始标题");
    expect(zhList.items[0]?.reason).toBe("save");
    expect(zhList.items[0]?.authorName).toBe("Site Admin");
    expect(zhList.items[0]?.contentLength).toBe("# V1\n第一版".length);
    expect("contentMd" in (zhList.items[0] as unknown as Record<string, unknown>)).toBe(false);

    const enList = (await (
      await req(`/v1/admin/entries/${entryId}/revisions?locale=en`, { headers: adminHeaders })
    ).json()) as { items: RevisionListItemDTO[] };
    expect(enList.items).toHaveLength(0);

    const detailRes = await req(`/v1/admin/entries/${entryId}/revisions/${zhList.items[0]!.id}`, {
      headers: adminHeaders,
    });
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as RevisionDetailDTO;
    expect(detail.title).toBe("初始标题");
    expect(detail.summary).toBe("初始摘要");
    expect(detail.contentMd).toBe("# V1\n第一版");
  });

  test("prunes revisions atomically to at most 20 per (entry_id, locale)", async () => {
    const { req, adminHeaders } = await setupRevisionsEnv();
    await req("/v1/admin/modules", {
      method: "PATCH",
      headers: adminHeaders,
      body: JSON.stringify({ modules: { revisions: true } }),
    });

    const createRes = await req("/v1/admin/entries", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        slug: "prune-post",
        type: "post",
        status: "draft",
        translations: [{ locale: "en", title: "V0", summary: "", contentMd: "Body 0" }],
      }),
    });
    const { id: entryId } = (await createRes.json()) as { id: number };

    for (let i = 1; i <= 25; i++) {
      const res = await req(`/v1/admin/entries/${entryId}`, {
        method: "PUT",
        headers: adminHeaders,
        body: JSON.stringify({
          slug: "prune-post",
          type: "post",
          status: "draft",
          translations: [{ locale: "en", title: `V${i}`, summary: "", contentMd: `Body ${i}` }],
        }),
      });
      expect(res.status).toBe(200);
    }

    const listRes = await req(`/v1/admin/entries/${entryId}/revisions?locale=en`, {
      headers: adminHeaders,
    });
    const { items } = (await listRes.json()) as { items: RevisionListItemDTO[] };
    expect(items).toHaveLength(20);
    expect(items[0]?.title).toBe("V24");
    expect(items[19]?.title).toBe("V5");
  });

  test("performs lossless restore with before-restore backup, recompiles Markdown, and supports deletion", async () => {
    const { sqlite, req, adminHeaders } = await setupRevisionsEnv();
    await req("/v1/admin/modules", {
      method: "PATCH",
      headers: adminHeaders,
      body: JSON.stringify({ modules: { revisions: true } }),
    });

    const createRes = await req("/v1/admin/entries", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        slug: "restore-post",
        type: "post",
        status: "published",
        translations: [
          {
            locale: "en",
            title: "Version One",
            summary: "Sum 1",
            contentMd: "## Original Heading",
          },
        ],
      }),
    });
    const { id: entryId } = (await createRes.json()) as { id: number };

    await req(`/v1/admin/entries/${entryId}`, {
      method: "PUT",
      headers: adminHeaders,
      body: JSON.stringify({
        slug: "restore-post",
        type: "post",
        status: "published",
        translations: [
          { locale: "en", title: "Version Two", summary: "Sum 2", contentMd: "## Updated Heading" },
        ],
      }),
    });

    const list1 = (await (
      await req(`/v1/admin/entries/${entryId}/revisions?locale=en`, { headers: adminHeaders })
    ).json()) as { items: RevisionListItemDTO[] };
    expect(list1.items).toHaveLength(1);
    const v1RevId = list1.items[0]!.id;

    const restoreRes = await req(`/v1/admin/entries/${entryId}/revisions/${v1RevId}/restore`, {
      method: "POST",
      headers: adminHeaders,
    });
    expect(restoreRes.status).toBe(200);
    const restored = (await restoreRes.json()) as RestoreRevisionResponseDTO;
    expect(restored.ok).toBe(true);
    expect(restored.title).toBe("Version One");
    expect(restored.contentMd).toBe("## Original Heading");

    const trRow = sqlite
      .prepare(
        "SELECT title, summary, content_md, rendered_html FROM entry_translations WHERE entry_id = ? AND locale = 'en'",
      )
      .get(entryId) as {
      title: string;
      summary: string;
      content_md: string;
      rendered_html: string;
    };
    expect(trRow.title).toBe("Version One");
    expect(trRow.summary).toBe("Sum 1");
    expect(trRow.content_md).toBe("## Original Heading");
    expect(trRow.rendered_html).toContain("Original Heading");

    const list2 = (await (
      await req(`/v1/admin/entries/${entryId}/revisions?locale=en`, { headers: adminHeaders })
    ).json()) as { items: RevisionListItemDTO[] };
    expect(list2.items).toHaveLength(2);
    const backup = list2.items.find((item) => item.reason === "before-restore");
    expect(backup).toBeDefined();
    expect(backup?.title).toBe("Version Two");

    const delRes = await req(`/v1/admin/entries/${entryId}/revisions/${backup!.id}`, {
      method: "DELETE",
      headers: adminHeaders,
    });
    expect(delRes.status).toBe(200);
    const delAgain = await req(`/v1/admin/entries/${entryId}/revisions/${backup!.id}`, {
      method: "DELETE",
      headers: adminHeaders,
    });
    expect(delAgain.status).toBe(404);
  });

  test("enforces authentication and author ownership (403 for non-owner author)", async () => {
    const { req, adminHeaders } = await setupRevisionsEnv();
    await req("/v1/admin/modules", {
      method: "PATCH",
      headers: adminHeaders,
      body: JSON.stringify({ modules: { revisions: true } }),
    });

    await req("/v1/users", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        username: "alice",
        displayName: "Alice",
        password: "password123",
        role: "author",
      }),
    });
    await req("/v1/users", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        username: "bob",
        displayName: "Bob",
        password: "password123",
        role: "author",
      }),
    });

    const login = async (username: string) => {
      const res = await req("/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password: "password123", mode: "token" }),
      });
      const body = (await res.json()) as AuthTokenResponse;
      return { Authorization: `Bearer ${body.accessToken!}`, "Content-Type": "application/json" };
    };

    const aliceHeaders = await login("alice");
    const bobHeaders = await login("bob");

    const createRes = await req("/v1/admin/entries", {
      method: "POST",
      headers: aliceHeaders,
      body: JSON.stringify({
        slug: "alice-post",
        type: "post",
        status: "draft",
        translations: [{ locale: "en", title: "Alice V1", summary: "", contentMd: "A1" }],
      }),
    });
    const { id: entryId } = (await createRes.json()) as { id: number };
    await req(`/v1/admin/entries/${entryId}`, {
      method: "PUT",
      headers: aliceHeaders,
      body: JSON.stringify({
        slug: "alice-post",
        type: "post",
        status: "draft",
        translations: [{ locale: "en", title: "Alice V2", summary: "", contentMd: "A2" }],
      }),
    });

    expect((await req(`/v1/admin/entries/${entryId}/revisions`)).status).toBe(401);

    const aliceListRes = await req(`/v1/admin/entries/${entryId}/revisions`, {
      headers: aliceHeaders,
    });
    expect(aliceListRes.status).toBe(200);
    const revId = ((await aliceListRes.json()) as { items: RevisionListItemDTO[] }).items[0]!.id;

    expect(
      (await req(`/v1/admin/entries/${entryId}/revisions`, { headers: bobHeaders })).status,
    ).toBe(403);
    expect(
      (await req(`/v1/admin/entries/${entryId}/revisions/${revId}`, { headers: bobHeaders }))
        .status,
    ).toBe(403);
    expect(
      (
        await req(`/v1/admin/entries/${entryId}/revisions/${revId}/restore`, {
          method: "POST",
          headers: bobHeaders,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await req(`/v1/admin/entries/${entryId}/revisions/${revId}`, {
          method: "DELETE",
          headers: bobHeaders,
        })
      ).status,
    ).toBe(403);

    // Cross-entry IDOR: Bob owns his own entry and tries to use Alice's revId against it -> 404
    const bobCreateRes = await req("/v1/admin/entries", {
      method: "POST",
      headers: bobHeaders,
      body: JSON.stringify({
        slug: "bob-post",
        type: "post",
        status: "draft",
        translations: [{ locale: "en", title: "Bob V1", summary: "", contentMd: "B1" }],
      }),
    });
    const { id: bobEntryId } = (await bobCreateRes.json()) as { id: number };

    expect(
      (await req(`/v1/admin/entries/${bobEntryId}/revisions/${revId}`, { headers: bobHeaders }))
        .status,
    ).toBe(404);
    expect(
      (
        await req(`/v1/admin/entries/${bobEntryId}/revisions/${revId}/restore`, {
          method: "POST",
          headers: bobHeaders,
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await req(`/v1/admin/entries/${bobEntryId}/revisions/${revId}`, {
          method: "DELETE",
          headers: bobHeaders,
        })
      ).status,
    ).toBe(404);
  });

  test("rolls back revision snapshot atomically when entry update fails with 409 conflict", async () => {
    const { req, adminHeaders } = await setupRevisionsEnv();
    await req("/v1/admin/modules", {
      method: "PATCH",
      headers: adminHeaders,
      body: JSON.stringify({ modules: { revisions: true } }),
    });

    const firstRes = await req("/v1/admin/entries", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        slug: "slug-taken",
        type: "post",
        status: "draft",
        translations: [{ locale: "en", title: "First", summary: "", contentMd: "F1" }],
      }),
    });
    expect(firstRes.status).toBe(201);

    const secondRes = await req("/v1/admin/entries", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        slug: "slug-second",
        type: "post",
        status: "draft",
        translations: [{ locale: "en", title: "Second", summary: "", contentMd: "S1" }],
      }),
    });
    expect(secondRes.status).toBe(201);
    const { id: secondId } = (await secondRes.json()) as { id: number };

    // Attempt conflicting slug update -> 409 Conflict must NOT create a ghost revision
    const conflictRes = await req(`/v1/admin/entries/${secondId}`, {
      method: "PUT",
      headers: adminHeaders,
      body: JSON.stringify({
        slug: "slug-taken",
        type: "post",
        status: "draft",
        translations: [{ locale: "en", title: "Second Updated", summary: "", contentMd: "S2" }],
      }),
    });
    expect(conflictRes.status).toBe(409);

    const revList = (await (
      await req(`/v1/admin/entries/${secondId}/revisions`, { headers: adminHeaders })
    ).json()) as { items: RevisionListItemDTO[] };
    expect(revList.items).toHaveLength(0);
  });
});
