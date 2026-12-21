import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fetchEntryPageFast, fetchPublishedEntriesBatchFast } from "@openrin/blog-core";
import type {
  AdminEntryDetailDTO,
  AdminEntryListItemDTO,
  EntryDetailDTO,
  EntrySummaryDTO,
  SearchResponseDTO,
  UnlockEntryResponseDTO,
} from "@openrin/blog-core/contracts";
import type { ApiErrorResponse, AuthTokenResponse } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import { registerFeedRoutes } from "@openrin/plugin-entries/feeds";
import { createApiApp, type RinEnv, type ServerEnv } from "@openrin/server";
import { searchEntriesFast } from "../../plugins/search/src/server/fast-search.ts";
import { createSqliteD1Mock } from "./d1-mock.ts";
import { createMockTaskQueue, drainMockTaskQueue, TEST_BUILTIN_PLUGINS } from "./test-plugins.ts";

function createTestEnv(extraEnv?: Partial<RinEnv>) {
  const sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  for (const file of [
    "0000_init.sql",
    "0001_moment_translations.sql",
    "0002_entry_translation_order.sql",
    "0005_media_variants.sql",
    "0011_entry_password.sql",
  ]) {
    sqlite.exec(readFileSync(resolve(import.meta.dir, `../../migrations/${file}`), "utf8"));
  }

  const mockQueue = createMockTaskQueue();
  const d1 = createSqliteD1Mock(sqlite);
  const env: RinEnv = {
    DB: d1,
    TASK_QUEUE: mockQueue.binding,
    ...extraEnv,
  };
  const api = createApiApp({ plugins: TEST_BUILTIN_PLUGINS });

  const feedApp = new Router<ServerEnv>();
  feedApp.use("*", async (c, next) => {
    c.set("rawDb", d1);
    return next();
  });
  registerFeedRoutes(feedApp);

  const req = async (path: string, init?: RequestInit) => {
    const res = await api.fetch(new Request(`https://rin.example${path}`, init), env);
    if (mockQueue.messages.length > 0) {
      await drainMockTaskQueue(mockQueue, env);
    }
    return res;
  };

  const reqWithEnv = async (overrideEnv: RinEnv, path: string, init?: RequestInit) => {
    const res = await api.fetch(new Request(`https://rin.example${path}`, init), overrideEnv);
    if (mockQueue.messages.length > 0) {
      await drainMockTaskQueue(mockQueue, overrideEnv);
    }
    return res;
  };

  const feedReq = (path: string) => feedApp.fetch(new Request(`https://rin.example${path}`), env);

  return { sqlite, d1, env, req, reqWithEnv, feedReq };
}

async function setupAdmin(req: (path: string, init?: RequestInit) => Promise<Response>) {
  const res = await req("/v1/setup", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      username: "admin",
      password: "supersecretpassword",
      defaultLocale: "en",
      siteName: "Rin Protected Test",
      mode: "token",
    }),
  });
  expect(res.status).toBe(201);
  const data = (await res.json()) as AuthTokenResponse;
  return { token: data.accessToken!, userId: data.user.id };
}

describe("Post password protection (#516)", () => {
  test("zero-leak masking across public API, fast-reader, feeds, and search + unlock & admin lifecycle", async () => {
    const { sqlite, d1, env, req, reqWithEnv, feedReq } = createTestEnv();
    const { token } = await setupAdmin(req);
    const authHeaders = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    };

    const secretToken = "TOP_SECRET_ALPHA_9981";
    const secretSummary = "Classified executive summary";
    const secretAiSummary = "Classified AI summary";

    // Create protected post + normal public post
    const createProtectedRes = await req("/v1/admin/entries", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        slug: "locked-diary",
        type: "post",
        status: "published",
        listed: true,
        password: "diary-pass-123",
        passwordHint: "Favorite year",
        translations: [
          {
            locale: "en",
            title: "Locked Diary",
            summary: secretSummary,
            aiSummary: secretAiSummary,
            contentMd: `## Chapter One\n\n${secretToken} confidential body text.\n\n## Chapter Two\n\nMore private notes.`,
          },
        ],
      }),
    });
    expect(createProtectedRes.status).toBe(201);
    const createdProtected = (await createProtectedRes.json()) as { id: number; slug: string };

    const createPublicRes = await req("/v1/admin/entries", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        slug: "open-post",
        type: "post",
        status: "published",
        listed: true,
        translations: [
          {
            locale: "en",
            title: "Open Post",
            summary: "Public summary",
            contentMd: "Visible public body with searchable keyword publicnote.",
          },
        ],
      }),
    });
    expect(createPublicRes.status).toBe(201);

    // 1. DB never stores plaintext password
    const dbRow = sqlite
      .query("SELECT password_hash, password_hint FROM entries WHERE id = ?")
      .get(createdProtected.id) as { password_hash: string; password_hint: string };
    expect(dbRow.password_hash).toMatch(/^[0-9a-f]{32}:[0-9a-f]{64}$/);
    expect(dbRow.password_hash).not.toContain("diary-pass-123");
    expect(dbRow.password_hint).toBe("Favorite year");

    // 2. Admin list & detail return hasPassword + passwordHint, NEVER password_hash
    const adminListRes = await req("/v1/admin/entries", { headers: authHeaders });
    expect(adminListRes.status).toBe(200);
    const adminListJson = (await adminListRes.json()) as { items: AdminEntryListItemDTO[] };
    const adminProtectedItem = adminListJson.items.find((i) => i.slug === "locked-diary");
    expect(adminProtectedItem?.hasPassword).toBe(true);
    expect(adminProtectedItem?.passwordHint).toBe("Favorite year");
    expect(JSON.stringify(adminListJson)).not.toContain(dbRow.password_hash);

    const adminDetailRes = await req(`/v1/admin/entries/${createdProtected.id}`, {
      headers: authHeaders,
    });
    expect(adminDetailRes.status).toBe(200);
    const adminDetail = (await adminDetailRes.json()) as AdminEntryDetailDTO;
    expect(adminDetail.hasPassword).toBe(true);
    expect(adminDetail.passwordHint).toBe("Favorite year");
    expect(JSON.stringify(adminDetail)).not.toContain(dbRow.password_hash);
    expect(JSON.stringify(adminDetail)).not.toContain("diary-pass-123");

    // 3. Public entries list & fast-reader mask protected entry completely
    const publicListRes = await req("/v1/entries?locale=en");
    expect(publicListRes.status).toBe(200);
    const publicListText = await publicListRes.text();
    expect(publicListText).not.toContain(secretToken);
    expect(publicListText).not.toContain(secretSummary);
    expect(publicListText).not.toContain(secretAiSummary);
    expect(publicListText).not.toContain(dbRow.password_hash);
    const publicList = JSON.parse(publicListText) as { items: EntrySummaryDTO[] };
    const lockedSummary = publicList.items.find((i) => i.slug === "locked-diary")!;
    expect(lockedSummary.isProtected).toBe(true);
    expect(lockedSummary.passwordHint).toBe("Favorite year");
    expect(lockedSummary.summary).toBe("");
    expect(lockedSummary.aiSummary).toBeNull();
    expect(lockedSummary.readingTimeMinutes).toBe(0);

    const fastBatch = await fetchPublishedEntriesBatchFast(d1, { includeHtml: true });
    expect(fastBatch.htmlByEntryLocale?.has(`${createdProtected.id}:en`)).toBe(false);

    // 4. Public entry detail & fast-reader mask body/markdown/toc/features/summary/aiSummary
    const publicDetailRes = await req("/v1/entries/locked-diary?locale=en");
    expect(publicDetailRes.status).toBe(200);
    const publicDetailText = await publicDetailRes.text();
    expect(publicDetailText).not.toContain(secretToken);
    expect(publicDetailText).not.toContain(secretSummary);
    expect(publicDetailText).not.toContain(secretAiSummary);
    expect(publicDetailText).not.toContain("Chapter One");
    expect(publicDetailText).not.toContain(dbRow.password_hash);
    const lockedDetail = JSON.parse(publicDetailText) as EntryDetailDTO;
    expect(lockedDetail.isProtected).toBe(true);
    expect(lockedDetail.passwordHint).toBe("Favorite year");
    expect(lockedDetail.renderedHtml).toBe("");
    expect(lockedDetail.contentMd).toBe("");
    expect(lockedDetail.toc).toEqual([]);
    expect(lockedDetail.summary).toBe("");
    expect(lockedDetail.aiSummary).toBeNull();

    const fastDetail = (await fetchEntryPageFast(d1, "locked-diary")).buildEntry("en");
    expect(fastDetail?.entry.isProtected).toBe(true);
    expect(fastDetail?.entry.renderedHtml).toBe("");
    expect(fastDetail?.entry.toc).toEqual([]);

    // 5. Feeds (RSS / Atom / JSON Feed) omit protected body HTML and summaries
    for (const path of ["/rss.xml", "/atom.xml", "/feed.json"]) {
      const feedRes = await feedReq(path);
      expect(feedRes.status).toBe(200);
      const body = await feedRes.text();
      expect(body).toContain("Locked Diary");
      expect(body).toContain("password-protected");
      expect(body).not.toContain(secretToken);
      expect(body).not.toContain(secretSummary);
      expect(body).not.toContain("Chapter One");
    }

    // 6. Search (API + fast-search) excludes protected entries completely
    const searchApiRes = await req(`/v1/search?q=${secretToken}`);
    expect(searchApiRes.status).toBe(200);
    const searchApiData = (await searchApiRes.json()) as SearchResponseDTO;
    expect(searchApiData.items).toHaveLength(0);

    const searchTitleRes = await req("/v1/search?q=Locked");
    expect(searchTitleRes.status).toBe(200);
    expect(((await searchTitleRes.json()) as SearchResponseDTO).items).toHaveLength(0);

    const fastSearchHits = await searchEntriesFast(d1, secretToken, "en");
    expect(fastSearchHits).toHaveLength(0);

    const publicSearchRes = await req("/v1/search?q=publicnote");
    expect(((await publicSearchRes.json()) as SearchResponseDTO).items).toHaveLength(1);

    // 7. Unlock endpoint: wrong password -> 403, missing -> 403, right -> 200 private no-store
    const wrongRes = await req("/v1/entries/locked-diary/unlock?locale=en", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.1" },
      body: JSON.stringify({ password: "wrong-password" }),
    });
    expect(wrongRes.status).toBe(403);
    const wrongErr = (await wrongRes.json()) as ApiErrorResponse;
    expect(wrongErr.error.messageKey).toBe("entries.invalidPassword");

    const okRes = await req("/v1/entries/locked-diary/unlock?locale=en", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.2" },
      body: JSON.stringify({ password: "diary-pass-123" }),
    });
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("Cache-Control")).toBe("private, no-store");
    expect(okRes.headers.get("Set-Cookie") ?? "").not.toContain("rin_d1_bm");
    const unlocked = (await okRes.json()) as UnlockEntryResponseDTO;
    expect(unlocked.ok).toBe(true);
    expect(unlocked.renderedHtml).toContain(secretToken);
    expect(unlocked.toc.length).toBeGreaterThanOrEqual(2);
    expect(unlocked.summary).toBe(secretSummary);
    expect(unlocked.aiSummary).toBe(secretAiSummary);

    // 8. Admin auto-unlock succeeds without supplying password
    const adminAutoRes = await req("/v1/entries/locked-diary/unlock?locale=en", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ autoUnlock: true }),
    });
    expect(adminAutoRes.status).toBe(200);
    expect(adminAutoRes.headers.get("Cache-Control")).toBe("private, no-store");
    expect(adminAutoRes.headers.get("Set-Cookie") ?? "").not.toContain("rin_d1_bm");
    const adminUnlocked = (await adminAutoRes.json()) as UnlockEntryResponseDTO;
    expect(adminUnlocked.renderedHtml).toContain(secretToken);

    // 8b. Non-owner signed-in author cannot auto-unlock another author's protected post
    const createAuthorRes = await req("/v1/users", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        username: "other-author",
        displayName: "Other Author",
        password: "other-author-password-123",
        role: "author",
      }),
    });
    expect(createAuthorRes.status).toBe(201);
    const loginAuthorRes = await req("/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "other-author",
        password: "other-author-password-123",
        mode: "token",
      }),
    });
    expect(loginAuthorRes.status).toBe(200);
    const otherAuthorToken = ((await loginAuthorRes.json()) as AuthTokenResponse).accessToken!;
    const otherAutoRes = await req("/v1/entries/locked-diary/unlock?locale=en", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${otherAuthorToken}`,
        "CF-Connecting-IP": "198.51.100.77",
      },
      body: JSON.stringify({ autoUnlock: true }),
    });
    expect(otherAutoRes.status).toBe(403);

    // 9. Rate limit per IP + slug when RATE_LIMITER is bound; disabled when unbound
    const rateCounts = new Map<string, number>();
    const limitedEnv = {
      ...env,
      RATE_LIMITER: {
        limit: async ({ key }: { key: string }) => {
          const next = (rateCounts.get(key) ?? 0) + 1;
          rateCounts.set(key, next);
          return { success: next <= 10 };
        },
      },
    } as unknown as RinEnv;
    for (let i = 0; i < 10; i++) {
      const r = await reqWithEnv(limitedEnv, "/v1/entries/locked-diary/unlock", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.55" },
        body: JSON.stringify({ password: "bad" }),
      });
      expect(r.status).toBe(403);
      expect(r.headers.get("X-Rin-RateLimit-Backend")).toBe("cf-rate-limiter");
    }
    const limitedRes = await reqWithEnv(limitedEnv, "/v1/entries/locked-diary/unlock", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.55" },
      body: JSON.stringify({ password: "diary-pass-123" }),
    });
    expect(limitedRes.status).toBe(429);
    expect(limitedRes.headers.get("X-Rin-RateLimit-Backend")).toBe("cf-rate-limiter");
    expect(Number(limitedRes.headers.get("Retry-After"))).toBeGreaterThan(0);

    // Different IP is unaffected
    const otherIpRes = await reqWithEnv(limitedEnv, "/v1/entries/locked-diary/unlock", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.99" },
      body: JSON.stringify({ password: "diary-pass-123" }),
    });
    expect(otherIpRes.status).toBe(200);

    // Unbound env disables rate limiting instead of falling back to per-isolate memory
    const unboundUnlockRes = await req("/v1/entries/locked-diary/unlock", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.55" },
      body: JSON.stringify({ password: "diary-pass-123" }),
    });
    expect(unboundUnlockRes.status).toBe(200);
    expect(unboundUnlockRes.headers.get("X-Rin-RateLimit-Backend")).toBe("disabled");

    // 10. Update leaving password undefined preserves existing password
    const preserveRes = await req(`/v1/admin/entries/${createdProtected.id}`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({
        slug: "locked-diary",
        type: "post",
        status: "published",
        listed: true,
        passwordHint: "Updated hint",
        translations: [
          {
            locale: "en",
            title: "Locked Diary",
            summary: secretSummary,
            aiSummary: secretAiSummary,
            contentMd: `## Chapter One\n\n${secretToken} confidential body text.`,
          },
        ],
      }),
    });
    expect(preserveRes.status).toBe(200);
    const stillUnlocksRes = await req("/v1/entries/locked-diary/unlock", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.3" },
      body: JSON.stringify({ password: "diary-pass-123" }),
    });
    expect(stillUnlocksRes.status).toBe(200);

    // 11. Change password rotates hash
    const rotateRes = await req(`/v1/admin/entries/${createdProtected.id}`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({
        slug: "locked-diary",
        type: "post",
        status: "published",
        listed: true,
        password: "new-password-456",
        translations: [
          {
            locale: "en",
            title: "Locked Diary",
            summary: secretSummary,
            contentMd: `## Chapter One\n\n${secretToken} confidential body text.`,
          },
        ],
      }),
    });
    expect(rotateRes.status).toBe(200);
    expect(
      (
        await req("/v1/entries/locked-diary/unlock", {
          method: "POST",
          headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.4" },
          body: JSON.stringify({ password: "diary-pass-123" }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await req("/v1/entries/locked-diary/unlock", {
          method: "POST",
          headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.5" },
          body: JSON.stringify({ password: "new-password-456" }),
        })
      ).status,
    ).toBe(200);

    // 12. Clearing password with "" makes entry public again
    const clearRes = await req(`/v1/admin/entries/${createdProtected.id}`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({
        slug: "locked-diary",
        type: "post",
        status: "published",
        listed: true,
        password: "",
        translations: [
          {
            locale: "en",
            title: "Locked Diary",
            summary: secretSummary,
            contentMd: `## Chapter One\n\n${secretToken} confidential body text.`,
          },
        ],
      }),
    });
    expect(clearRes.status).toBe(200);

    const unlockedPublicRes = await req("/v1/entries/locked-diary?locale=en");
    const unlockedPublic = (await unlockedPublicRes.json()) as EntryDetailDTO;
    expect(unlockedPublic.isProtected).toBe(false);
    expect(unlockedPublic.passwordHint).toBeNull();
    expect(unlockedPublic.renderedHtml).toContain(secretToken);

    const searchAfterClear = (await (
      await req(`/v1/search?q=${secretToken}`)
    ).json()) as SearchResponseDTO;
    expect(searchAfterClear.items).toHaveLength(1);

    // 13. Updating an unprotected entry with passwordHint alone does not persist an orphaned hint
    const orphanHintRes = await req(`/v1/admin/entries/${createdProtected.id}`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({
        slug: "locked-diary",
        type: "post",
        status: "published",
        listed: true,
        passwordHint: "Should not persist without password",
        translations: [
          {
            locale: "en",
            title: "Locked Diary",
            summary: secretSummary,
            contentMd: `## Chapter One\n\n${secretToken} confidential body text.`,
          },
        ],
      }),
    });
    expect(orphanHintRes.status).toBe(200);
    const afterOrphanHint = (await (
      await req(`/v1/admin/entries/${createdProtected.id}`, { headers: authHeaders })
    ).json()) as AdminEntryDetailDTO;
    expect(afterOrphanHint.hasPassword).toBe(false);
    expect(afterOrphanHint.passwordHint).toBeNull();
  });
});
