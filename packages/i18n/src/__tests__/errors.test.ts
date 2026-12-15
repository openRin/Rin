import { describe, expect, test } from "bun:test";
import { SUPPORTED_LOCALES } from "@openrin/contracts/lite";
import {
  resolveRequestLocale,
  SERVER_ERROR_MESSAGES,
  type ServerErrorKey,
  translateServerError,
} from "../errors.ts";

describe("server error i18n", () => {
  test("all locales define the exact same non-empty set of ServerErrorKeys", () => {
    const baseKeys = Object.keys(SERVER_ERROR_MESSAGES.en).sort();
    for (const locale of SUPPORTED_LOCALES) {
      const dict = SERVER_ERROR_MESSAGES[locale];
      const keys = Object.keys(dict).sort();
      expect(keys).toEqual(baseKeys);
      for (const key of baseKeys as ServerErrorKey[]) {
        expect(dict[key].trim().length).toBeGreaterThan(0);
      }
    }
  });

  test("resolveRequestLocale respects X-Rin-Locale precedence and Accept-Language q-weights", () => {
    expect(resolveRequestLocale("en-US,en;q=0.9", "zh-CN")).toBe("zh-CN");
    expect(resolveRequestLocale("en;q=0.5, zh-CN;q=0.9, ja;q=0.8")).toBe("zh-CN");
    expect(resolveRequestLocale("zh-HK,zh-TW;q=0.8")).toBe("zh-TW");
    expect(resolveRequestLocale("zh-Hant")).toBe("zh-TW");
    expect(resolveRequestLocale("zh,en;q=0.8")).toBe("zh-CN");
    expect(resolveRequestLocale("ja-JP,en;q=0.5")).toBe("ja");
    expect(resolveRequestLocale("fr-FR,de;q=0.8")).toBe("en");
    expect(resolveRequestLocale(undefined, undefined)).toBe("en");
  });

  test("translateServerError interpolates parameters cleanly", () => {
    expect(translateServerError("zh-CN", "users.usernameExists", { username: "alice" })).toBe(
      "用户名“alice”已存在",
    );
    expect(translateServerError("en", "common.requestFailed", { status: 503 })).toBe(
      "Request failed (503)",
    );
  });
});
