import { describe, expect, it } from "bun:test";
import { buildWorkerErrorResponse, isDatabaseUnavailableError } from "../worker-error.ts";

describe("worker-error boundary", () => {
  it("detects D1 quota/availability errors", () => {
    expect(
      isDatabaseUnavailableError(new Error("D1_ERROR: exceeded daily limit [code: 7500]")),
    ).toBe(true);
    expect(isDatabaseUnavailableError(new Error("Unexpected TypeError"))).toBe(false);
  });

  it("returns 503 JSON with Retry-After on API routes for D1 quota failures", async () => {
    const res = buildWorkerErrorResponse(
      new URL("https://example.com/api/v1/site"),
      new Error("exceeded D1 free tier daily row read limit [code: 7500]"),
    );
    expect(res.status).toBe(503);
    expect(res.headers.get("Retry-After")).toBe("60");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const json = (await res.json()) as { error: { code: string; messageKey: string } };
    expect(json.error.code).toBe("SERVICE_UNAVAILABLE");
    expect(json.error.messageKey).toBe("common.serviceUnavailable");
  });

  it("returns 503 HTML on page routes for D1 quota failures", async () => {
    const res = buildWorkerErrorResponse(
      new URL("https://example.com/"),
      new Error("D1_ERROR [code: 7500]"),
    );
    expect(res.status).toBe(503);
    expect(res.headers.get("Content-Type")).toContain("text/html");
    expect(await res.text()).toContain("503 Service Unavailable");
  });

  it("returns 500 JSON and HTML for generic errors", async () => {
    const apiRes = buildWorkerErrorResponse(
      new URL("https://example.com/api/v1/site"),
      new Error("boom"),
    );
    expect(apiRes.status).toBe(500);
    expect(apiRes.headers.get("Retry-After")).toBeNull();
    const json = (await apiRes.json()) as { error: { code: string } };
    expect(json.error.code).toBe("INTERNAL_ERROR");

    const pageRes = buildWorkerErrorResponse(new URL("https://example.com/"), new Error("boom"));
    expect(pageRes.status).toBe(500);
    expect(await pageRes.text()).toContain("500 Internal Server Error");
  });
});
