import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ApiErrorResponse, AuthTokenResponse } from "@openrin/contracts";
import { createApiApp, type RinEnv } from "../index.ts";
import { createSqliteD1Mock } from "./d1-mock.ts";
import { TEST_BUILTIN_PLUGINS } from "./test-plugins.ts";

function createBootstrappedEnv() {
  const sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  sqlite.exec(
    readFileSync(
      resolve(import.meta.dir, "../../../../node_modules/@openrin/db/migrations/0000_init.sql"),
      "utf8",
    ),
  );
  sqlite.exec(
    readFileSync(
      resolve(
        import.meta.dir,
        "../../../../node_modules/@openrin/db/migrations/0001_moment_translations.sql",
      ),
      "utf8",
    ),
  );
  sqlite.exec(
    readFileSync(
      resolve(
        import.meta.dir,
        "../../../../node_modules/@openrin/db/migrations/0002_entry_translation_order.sql",
      ),
      "utf8",
    ),
  );

  const env: RinEnv = { DB: createSqliteD1Mock(sqlite) };
  const api = createApiApp({ plugins: TEST_BUILTIN_PLUGINS });
  const req = (path: string, init?: RequestInit) =>
    api.fetch(new Request(`https://rin.example${path}`, init), env);

  return { sqlite, env, api, req };
}

describe("HTTP error localization", () => {
  test("localizes last-admin downgrade error via X-Rin-Locale and Accept-Language", async () => {
    const { req } = createBootstrappedEnv();

    const setupRes = await req("/v1/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "admin",
        password: "supersecretpassword",
        defaultLocale: "en",
        siteName: "Rin Test",
        mode: "token",
      }),
    });
    expect(setupRes.status).toBe(201);
    const setupData = (await setupRes.json()) as AuthTokenResponse;
    const token = setupData.accessToken!;
    const adminId = setupData.user.id;

    const patch = (headers: Record<string, string>) =>
      req(`/v1/users/${adminId}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          ...headers,
        },
        body: JSON.stringify({ role: "member" }),
      });

    const zhCnRes = await patch({ "X-Rin-Locale": "zh-CN" });
    expect(zhCnRes.status).toBe(400);
    const zhCnErr = (await zhCnRes.json()) as ApiErrorResponse;
    expect(zhCnErr.error.code).toBe("BAD_REQUEST");
    expect(zhCnErr.error.messageKey).toBe("users.cannotDowngradeLastAdmin");
    expect(zhCnErr.error.message).toBe("无法降级或禁用最后一位活跃管理员");

    const acceptZhRes = await patch({ "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8" });
    expect(acceptZhRes.status).toBe(400);
    expect(((await acceptZhRes.json()) as ApiErrorResponse).error.message).toBe(
      "无法降级或禁用最后一位活跃管理员",
    );

    const zhTwRes = await patch({ "Accept-Language": "zh-HK,zh-TW;q=0.8" });
    expect(zhTwRes.status).toBe(400);
    expect(((await zhTwRes.json()) as ApiErrorResponse).error.message).toBe(
      "無法降級或停用最後一位活躍管理員",
    );

    const jaRes = await patch({ "Accept-Language": "ja-JP,ja;q=0.9" });
    expect(jaRes.status).toBe(400);
    expect(((await jaRes.json()) as ApiErrorResponse).error.message).toBe(
      "最後の有効な管理者を降格または無効化できません",
    );

    const defaultRes = await patch({});
    expect(defaultRes.status).toBe(400);
    expect(((await defaultRes.json()) as ApiErrorResponse).error.message).toBe(
      "Cannot downgrade or disable the last active administrator",
    );
  });

  test("localizes 401, 400 validation, 404, and exposes locale headers in CORS preflight", async () => {
    const { req } = createBootstrappedEnv();

    const unauthRes = await req("/v1/users", {
      headers: { "Accept-Language": "zh-CN" },
    });
    expect(unauthRes.status).toBe(401);
    const unauthErr = (await unauthRes.json()) as ApiErrorResponse;
    expect(unauthErr.error.messageKey).toBe("auth.required");
    expect(unauthErr.error.message).toBe("请先登录");

    const validationRes = await req("/v1/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Rin-Locale": "ja",
      },
      body: JSON.stringify({}),
    });
    expect(validationRes.status).toBe(400);
    const validationErr = (await validationRes.json()) as ApiErrorResponse;
    expect(validationErr.error.messageKey).toBe("auth.invalidLoginPayload");
    expect(validationErr.error.message).toBe("ログイン入力が無効です");

    const notFoundRes = await req("/v1/does-not-exist", {
      headers: { "Accept-Language": "zh-TW" },
    });
    expect(notFoundRes.status).toBe(404);
    const notFoundErr = (await notFoundRes.json()) as ApiErrorResponse;
    expect(notFoundErr.error.messageKey).toBe("common.endpointNotFound");
    expect(notFoundErr.error.message).toBe("API 端點不存在");

    const preflightRes = await req("/v1/users", {
      method: "OPTIONS",
      headers: { Origin: "https://rin.example" },
    });
    expect(preflightRes.status).toBe(204);
    const allowHeaders = preflightRes.headers.get("Access-Control-Allow-Headers") ?? "";
    expect(allowHeaders).toContain("Accept-Language");
    expect(allowHeaders).toContain("X-Rin-Locale");
  });
});
