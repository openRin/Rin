import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import type { Variables, JWTUtils, CacheImpl } from "../../core/hono-types";
import { createMockDB, createMockEnv, cleanupTestDB } from "../../../tests/fixtures";
import type { Database } from "bun:sqlite";
import {
  ImagesService,
  collectImageReferences,
  isRinUploadKey,
  type ReferenceDocument,
} from "../images";

class TestCacheImpl implements CacheImpl {
  private data = new Map<string, any>();

  async get(key: string): Promise<any | null> {
    return this.data.get(key) ?? null;
  }

  async set(key: string, value: any, _save?: boolean): Promise<void> {
    this.data.set(key, value);
  }

  async delete(key: string, _save?: boolean): Promise<void> {
    this.data.delete(key);
  }

  async deletePrefix(prefix: string, _save?: boolean): Promise<void> {
    for (const key of this.data.keys()) {
      if (key.startsWith(prefix)) {
        this.data.delete(key);
      }
    }
  }

  async getOrSet<T>(key: string, factory: () => Promise<T>): Promise<T> {
    const cached = await this.get(key);
    if (cached !== null) return cached;
    const value = await factory();
    await this.set(key, value);
    return value;
  }

  async getOrDefault<T>(key: string, defaultValue: T): Promise<T> {
    const cached = await this.get(key);
    return cached !== null ? cached : defaultValue;
  }

  async getBySuffix(_suffix: string): Promise<any[]> {
    return [];
  }

  async all(): Promise<Map<string, any>> {
    return new Map(this.data);
  }

  async save(): Promise<void> {}

  async clear(): Promise<void> {
    this.data.clear();
  }
}

type FakeObject = { key: string; size: number; uploaded: string };

function createFakeBucket(objects: FakeObject[]) {
  const store = new Map<string, FakeObject>(objects.map((object) => [object.key, object]));

  return {
    store,
    list: async (options?: any) => {
      const prefix = options?.prefix ?? "";
      const limit = options?.limit ?? 1000;
      const matching = [...store.values()].filter((object) => object.key.startsWith(prefix));
      const truncated = matching.length > limit;
      const page = matching.slice(0, limit);

      return {
        objects: page.map((object) => ({
          key: object.key,
          size: object.size,
          uploaded: new Date(object.uploaded),
          httpMetadata: { contentType: "image/png" },
        })),
        truncated,
        cursor: truncated ? "next-cursor" : undefined,
      };
    },
    delete: async (key: string) => {
      store.delete(key);
    },
  };
}

const HASH_A = "a".repeat(40);
const HASH_B = "b".repeat(40);
const NAME_A = `${HASH_A}.png`;
const NAME_B = `${HASH_B}.jpg`;

describe("isRinUploadKey", () => {
  it("accepts content hash keys", () => {
    expect(isRinUploadKey(`${HASH_A}.png`)).toBe(true);
    expect(isRinUploadKey(`images/${HASH_A}.jpeg`)).toBe(true);
    expect(isRinUploadKey(`a/b/c/${HASH_B}.webp`)).toBe(true);
  });

  it("rejects other objects", () => {
    expect(isRinUploadKey("favicon.ico")).toBe(false);
    expect(isRinUploadKey("images/photo.png")).toBe(false);
    expect(isRinUploadKey(`${HASH_A.toUpperCase()}.png`)).toBe(false);
    expect(isRinUploadKey(`${"a".repeat(39)}.png`)).toBe(false);
    expect(isRinUploadKey(`${HASH_A}.png.bak`)).toBe(false);
    expect(isRinUploadKey("")).toBe(false);
  });
});

describe("collectImageReferences", () => {
  it("collects every reference location", () => {
    const documents: ReferenceDocument[] = [
      {
        type: "feed",
        id: 1,
        label: "My Feed",
        texts: [`<img src="https://cdn.example.com/${NAME_A}">`],
      },
      {
        type: "moment",
        id: 2,
        label: "moment #2",
        texts: [`look ${NAME_A} #blurhash=abc`],
      },
      {
        type: "config",
        id: "site.avatar",
        label: "site.avatar",
        texts: [JSON.stringify({ avatar: `https://cdn.example.com/${NAME_A}` })],
      },
      {
        type: "comment",
        id: 3,
        label: "comment #3",
        texts: [`unrelated ${NAME_B}`],
      },
    ];

    const result = collectImageReferences(documents, [NAME_A, NAME_B]);

    expect(result.get(NAME_A)!.length).toBe(3);
    expect(result.get(NAME_A)!.map((reference) => reference.type)).toEqual([
      "feed",
      "moment",
      "config",
    ]);
    expect(result.get(NAME_A)![0].label).toBe("My Feed");
    expect(result.get(NAME_A)![2].label).toBe("site.avatar");
    expect(result.get(NAME_B)!.length).toBe(1);
    expect(result.get(NAME_B)![0].type).toBe("comment");
  });
});

describe("ImagesService", () => {
  let db: any;
  let sqlite: Database;
  let env: Env;
  let bucket: ReturnType<typeof createFakeBucket>;
  let app: Hono<{ Bindings: Env; Variables: Variables }>;

  beforeEach(async () => {
    const mockDB = createMockDB();
    db = mockDB.db;
    sqlite = mockDB.sqlite;

    bucket = createFakeBucket([
      { key: `images/${NAME_A}`, size: 1024, uploaded: "2024-01-01T00:00:00.000Z" },
      { key: `images/${NAME_B}`, size: 2048, uploaded: "2024-02-01T00:00:00.000Z" },
      { key: "favicon.ico", size: 100, uploaded: "2024-03-01T00:00:00.000Z" },
    ]);

    env = {
      ...createMockEnv(),
      R2_BUCKET: bucket as unknown as R2Bucket,
    } as unknown as Env;

    app = new Hono<{ Bindings: Env; Variables: Variables }>();
    app.use(
      createMiddleware<{ Bindings: Env; Variables: Variables }>(async (c, next) => {
        c.set("db", db);
        c.set("cache", new TestCacheImpl());
        c.set("serverConfig", new TestCacheImpl());
        c.set("clientConfig", new TestCacheImpl());
        c.set("jwt", {
          sign: async (payload: any) => `mock_token_${payload.id}`,
          verify: async (token: string) => (token.startsWith("mock_token_") ? { id: 1 } : null),
        } as JWTUtils);
        c.set("oauth2", undefined);
        c.set("admin", false);
        c.set("env", env);
        c.set("uid", undefined);

        await next();
      }),
    );
    app.route("/images", ImagesService());

    sqlite.exec(`
      INSERT INTO users (id, username, openid, avatar, permission)
      VALUES (1, 'testuser', 'gh_test', 'avatar.png', 1);
    `);
  });

  afterEach(() => {
    cleanupTestDB(sqlite);
  });

  function createAdminApp(admin = true, withConfigReference = true) {
    const adminApp = new Hono<{ Bindings: Env; Variables: Variables }>();
    adminApp.use(
      createMiddleware<{ Bindings: Env; Variables: Variables }>(async (c, next) => {
        c.set("db", db);
        c.set("cache", new TestCacheImpl());
        const serverConfig = new TestCacheImpl();
        if (withConfigReference) {
          await serverConfig.set("site.avatar", `https://cdn.example.com/${NAME_B}`);
        }
        c.set("serverConfig", serverConfig);
        c.set("clientConfig", new TestCacheImpl());
        c.set("jwt", {
          sign: async (payload: any) => `mock_token_${payload.id}`,
          verify: async (token: string) => (token.startsWith("mock_token_") ? { id: 1 } : null),
        } as JWTUtils);
        c.set("oauth2", undefined);
        c.set("admin", admin);
        c.set("env", env);
        c.set("uid", 1);

        await next();
      }),
    );
    adminApp.route("/images", ImagesService());
    return adminApp;
  }

  it("rejects non-admin requests", async () => {
    const response = await app.request("/images/scan");
    expect(response.status).toBe(401);
  });

  it("scans images and their references", async () => {
    sqlite.exec(`
      INSERT INTO feeds (id, alias, title, summary, ai_summary, content, draft, listed, uid)
      VALUES (1, 'alias', 'Draft Feed', '', '', '<img src="https://cdn.example.com/${NAME_A}">', 1, 1, 1);
      INSERT INTO moments (id, content, uid) VALUES (1, 'moment ${NAME_A} #blurhash=xyz', 1);
      INSERT INTO comments (id, feed_id, user_id, content) VALUES (1, 1, 1, 'comment text');
      INSERT INTO friends (id, name, desc, avatar, url, uid)
      VALUES (1, 'Friend', 'desc', 'https://cdn.example.com/${NAME_A}', 'https://friend.example.com', 1);
    `);

    const response = await createAdminApp().request("/images/scan");
    expect(response.status).toBe(200);

    const body = (await response.json()) as any;
    expect(body.complete).toBe(true);
    expect(body.warnings).toEqual([]);
    expect(body.images.length).toBe(2);

    const imageA = body.images.find((image: any) => image.name === NAME_A);
    expect(imageA.key).toBe(`images/${NAME_A}`);
    expect(imageA.size).toBe(1024);
    expect(imageA.uploadedAt).toBe("2024-01-01T00:00:00.000Z");
    expect(imageA.references.map((reference: any) => reference.type)).toEqual([
      "feed",
      "moment",
      "friend",
    ]);

    const imageB = body.images.find((image: any) => image.name === NAME_B);
    expect(imageB.references.map((reference: any) => reference.type)).toEqual(["config"]);
    expect(imageB.references[0].label).toBe("site.avatar");
  });

  it("exports a CSV manifest", async () => {
    const response = await createAdminApp().request("/images/manifest");
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("text/csv; charset=utf-8");
    expect(response.headers.get("Content-Disposition")).toContain("rin-images-manifest.csv");

    const csv = await response.text();
    const lines = csv.trim().split("\n");
    expect(lines[0]).toBe("key,name,url,size,uploadedAt,referenced,references");
    expect(lines.length).toBe(3);
    expect(csv).toContain(`images/${NAME_A}`);
  });

  it("deletes only unreferenced images", async () => {
    sqlite.exec(`
      INSERT INTO feeds (id, alias, title, summary, ai_summary, content, draft, listed, uid)
      VALUES (1, 'alias', 'Feed', '', '', 'content ${NAME_A}', 1, 1, 1);
    `);

    const response = await createAdminApp(true, false).request("/images/delete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ keys: [`images/${NAME_A}`, `images/${NAME_B}`, "images/unknown.png"] }),
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as any;
    expect(body.deleted).toEqual([`images/${NAME_B}`]);
    expect(body.skipped.length).toBe(2);
    expect(body.skipped[0].key).toBe(`images/${NAME_A}`);
    expect(body.skipped[1].key).toBe("images/unknown.png");
    expect(body.failed).toEqual([]);
    expect(bucket.store.has(`images/${NAME_B}`)).toBe(false);
    expect(bucket.store.has(`images/${NAME_A}`)).toBe(true);
  });

  it("refuses deletion when the scan is incomplete", async () => {
    (env as any).R2_BUCKET = {
      list: async () => {
        throw new Error("bucket unavailable");
      },
      delete: async () => {},
    };
    const response = await createAdminApp(true, false).request("/images/delete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ keys: [`images/${NAME_B}`] }),
    });

    expect(response.status).toBe(409);
    const body = (await response.json()) as any;
    expect(body.error).toContain("Scan is incomplete");
    expect(bucket.store.has(`images/${NAME_B}`)).toBe(true);
  });

  it("rejects invalid delete payloads", async () => {
    const response = await createAdminApp(true, false).request("/images/delete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ keys: "nope" }),
    });

    expect(response.status).toBe(400);
    const body = (await response.json()) as any;
    expect(typeof body.error).toBe("string");
  });
});
