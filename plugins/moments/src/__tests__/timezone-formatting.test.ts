import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { formatDateInTz, formatDateTimeInTz } from "@openrin/blog-core/format-time";

describe("moments timezone formatting", () => {
  test("formatDateTimeInTz and formatDateInTz convert UTC midnight in Asia/Shanghai", () => {
    expect(formatDateTimeInTz("2026-12-19T16:30:00.000Z", "Asia/Shanghai")).toBe(
      "2026-12-20 00:30",
    );
    expect(formatDateTimeInTz("2026-12-19T16:30:00.000Z", "Asia/Shanghai", { seconds: true })).toBe(
      "2026-12-20 00:30:00",
    );
    expect(formatDateInTz("2026-12-19T16:30:00.000Z", "Asia/Shanghai")).toBe("2026-12-20");
    expect(formatDateTimeInTz("2026-12-19 16:30:00", "Asia/Shanghai")).toBe("2026-12-20 00:30");
    expect(formatDateTimeInTz("2026-12-19T16:00:00.000Z", "Asia/Shanghai")).toBe(
      "2026-12-20 00:00",
    );
    expect(formatDateTimeInTz("2026-12-19T16:30:00.000Z", "Invalid/Zone")).toBe("2026-12-19 16:30");
    expect(formatDateTimeInTz("invalid", "Asia/Shanghai")).toBe("invalid");
    expect(formatDateTimeInTz(undefined, "Asia/Shanghai")).toBe("");
  });

  test("MomentsPage.vue formats createdAt with siteTimeZone instead of raw UTC slice", () => {
    const vue = readFileSync(resolve(import.meta.dir, "../admin/MomentsPage.vue"), "utf8");
    expect(vue).not.toContain('.slice(0, 16).replace("T", " ")');
    expect(vue).toContain("formatDateTimeInTz(m.createdAt, siteTimeZone)");
  });
});
