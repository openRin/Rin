import { describe, expect, test } from "bun:test";
import * as v from "../validate.ts";

describe("@openrin/contracts Micro-Validator", () => {
  test("validates objects, defaults, nullable, union, pipe, and reports nested paths", () => {
    const Schema = v.object({
      name: v.pipe(v.string(), v.trim(), v.minLength(2)),
      age: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(120)), 18),
      email: v.optional(
        v.nullable(v.union([v.literal(""), v.pipe(v.string(), v.trim(), v.email())])),
      ),
      tags: v.optional(v.array(v.string()), []),
      role: v.picklist(["admin", "member"] as const),
    });

    const ok = v.safeParse(Schema, { name: "  Alice ", role: "admin", email: "a@example.com" });
    expect(ok.success).toBe(true);
    if (ok.success) {
      expect(ok.output).toEqual({
        name: "Alice",
        age: 18,
        email: "a@example.com",
        tags: [],
        role: "admin",
      });
    }

    const bad = v.safeParse(Schema, { name: " ", role: "admin", age: 200 });
    expect(bad.success).toBe(false);
    if (!bad.success) {
      expect(bad.issues[0]?.path).toEqual([{ key: "name" }]);
    }
  });

  test("supports record, check, url, and transform", () => {
    const NumFromStr = v.pipe(
      v.union([v.number(), v.string()]),
      v.transform((x) => Number(x)),
      v.check((n) => Number.isFinite(n), "must be finite"),
    );
    const parsed = v.safeParse(v.record(v.string(), NumFromStr), { a: "42", b: 7 });
    expect(parsed).toEqual({ success: true, output: { a: 42, b: 7 } });
    expect(v.safeParse(v.pipe(v.string(), v.url()), "https://rin.example").success).toBe(true);
    expect(v.safeParse(v.pipe(v.string(), v.url()), "not-a-url").success).toBe(false);
  });
});
