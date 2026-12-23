import { describe, expect, test } from "bun:test";
import { buildEventRequestContext } from "../request-context.ts";

describe("buildEventRequestContext", () => {
  test("strips sensitive headers while preserving standard metadata headers", () => {
    const req = new Request("https://blog.example/v1/comments", {
      method: "POST",
      headers: {
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36",
        "Sec-CH-UA-Platform": '"macOS"',
        "Accept-Language": "zh-CN,zh;q=0.9",
        Referer: "https://blog.example/post/hello",
        "CF-Connecting-IP": "203.0.113.10",
        Cookie: "rin_session=secret",
        "Set-Cookie": "rin_session=secret; HttpOnly",
        Authorization: "Bearer pat_secret",
        "Proxy-Authorization": "Basic secret",
        "X-API-Key": "key_secret",
        "X-Auth-Token": "tok_secret",
        "X-CSRF-Token": "csrf_secret",
        "X-XSRF-Token": "xsrf_secret",
        "X-Forwarded-Authorization": "Bearer fwd_secret",
        "X-Real-Authorization": "Bearer real_secret",
        "CF-Access-Jwt-Assertion": "jwt_secret",
        "CF-Access-Authenticated-User-Email": "admin@example.com",
        "CF-Access-Client-Secret": "client_secret",
        "X-Rin-Internal-Token": "internal_secret",
        "X-Rin-Auth-Bypass": "1",
      },
    });

    const ctx = buildEventRequestContext(req);
    expect(ctx.ip).toBe("203.0.113.10");
    expect(ctx.header("user-agent")).toBe(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36",
    );
    expect(ctx.header("USER-AGENT")).toBe(ctx.headers["user-agent"]);
    expect(ctx.header("sec-ch-ua-platform")).toBe('"macOS"');
    expect(ctx.header("accept-language")).toBe("zh-CN,zh;q=0.9");
    expect(ctx.header("referer")).toBe("https://blog.example/post/hello");

    for (const forbidden of [
      "cookie",
      "set-cookie",
      "authorization",
      "proxy-authorization",
      "x-api-key",
      "x-auth-token",
      "x-csrf-token",
      "x-xsrf-token",
      "x-forwarded-authorization",
      "x-real-authorization",
      "cf-access-jwt-assertion",
      "cf-access-authenticated-user-email",
      "cf-access-client-secret",
      "x-rin-internal-token",
      "x-rin-auth-bypass",
    ]) {
      expect(ctx.headers[forbidden]).toBeUndefined();
      expect(ctx.header(forbidden)).toBeUndefined();
    }

    expect(ctx.header("__proto__")).toBeUndefined();
    expect(ctx.header("constructor")).toBeUndefined();
    expect(Object.getPrototypeOf(ctx.headers)).toBeNull();
    expect((ctx.headers as Record<string, unknown>).toString).toBeUndefined();
    expect(Object.isFrozen(ctx)).toBe(true);
    expect(Object.isFrozen(ctx.headers)).toBe(true);
  });

  test("strips repo deploy/secret headers and keeps priority metadata headers under header flooding", () => {
    const headers = new Headers();
    for (let i = 0; i < 80; i++) {
      headers.set(`a-flood-${String(i).padStart(2, "0")}`, `v${i}`);
    }
    headers.set("User-Agent", "RealAgent/2.0");
    headers.set("Accept-Language", "en-US");
    headers.set("Referer", "https://blog.example/post/1");
    headers.set("X-Rin-Deploy-Nonce", "deploy-secret");
    headers.set("X-Rin-Secret-Key", "secret-key");
    headers.set("X-Original-Authorization", "Bearer leaked");
    headers.set("X-Auth-Request-Email", "admin@example.com");

    const ctx = buildEventRequestContext(new Request("https://blog.example", { headers }));
    expect(ctx.header("user-agent")).toBe("RealAgent/2.0");
    expect(ctx.header("accept-language")).toBe("en-US");
    expect(ctx.header("referer")).toBe("https://blog.example/post/1");
    expect(ctx.header("x-rin-deploy-nonce")).toBeUndefined();
    expect(ctx.header("x-rin-secret-key")).toBeUndefined();
    expect(ctx.header("x-original-authorization")).toBeUndefined();
    expect(ctx.header("x-auth-request-email")).toBeUndefined();
    expect(Object.keys(ctx.headers).length).toBeLessThanOrEqual(64);
  });

  test("extracts allowlisted cf properties and omits cf when absent", () => {
    const plainReq = new Request("https://blog.example/v1/comments");
    const plainCtx = buildEventRequestContext(plainReq);
    expect(plainCtx.cf).toBeUndefined();
    expect(plainCtx.ip).toBe("anon");

    const cfReq = new Request("https://blog.example/v1/comments", {
      headers: { "X-Forwarded-For": "198.51.100.7, 10.0.0.1" },
    });
    Object.defineProperty(cfReq, "cf", {
      value: {
        country: "JP",
        region: "Tokyo",
        regionCode: "13",
        city: "Chiyoda",
        timezone: "Asia/Tokyo",
        asn: 13335,
        asOrganization: "Cloudflare",
        colo: "NRT",
        clientTrustScore: 99,
        botManagement: { verifiedBot: false },
      },
    });

    const cfCtx = buildEventRequestContext(cfReq);
    expect(cfCtx.ip).toBe("198.51.100.7");
    expect(cfCtx.cf).toEqual({
      country: "JP",
      region: "Tokyo",
      regionCode: "13",
      city: "Chiyoda",
      timezone: "Asia/Tokyo",
      asn: 13335,
      asOrganization: "Cloudflare",
      colo: "NRT",
    });
    expect(Object.isFrozen(cfCtx.cf)).toBe(true);
    expect((cfCtx.cf as Record<string, unknown>).botManagement).toBeUndefined();
    expect((cfCtx.cf as Record<string, unknown>).clientTrustScore).toBeUndefined();
  });

  test("caps header count at 64 and truncates header values at 512 chars", () => {
    const headers = new Headers();
    headers.set("X-Long", "a".repeat(800));
    for (let i = 0; i < 80; i++) {
      headers.set(`X-Test-${i}`, `val-${i}`);
    }
    const ctx = buildEventRequestContext(new Request("https://blog.example", { headers }));
    expect(Object.keys(ctx.headers).length).toBeLessThanOrEqual(64);
    expect(ctx.header("x-long")?.length).toBe(512);
  });
});
