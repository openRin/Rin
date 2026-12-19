import { describe, expect, test } from "bun:test";
import {
  buildNativeZip,
  MAX_ENTRY_BYTES,
  MAX_TOTAL_BYTES,
  MAX_ZIP_ENTRIES,
  unzipNative,
} from "../lib/zip-native.ts";

describe("zip-native security and size bounds", () => {
  test("configures archive limits for large legitimate exports", () => {
    expect(MAX_ZIP_ENTRIES).toBe(20000);
    expect(MAX_ENTRY_BYTES).toBe(32 * 1024 * 1024);
    expect(MAX_TOTAL_BYTES).toBe(96 * 1024 * 1024);
  });

  test("uses null-prototype entries map and drops prototype pollution segments", async () => {
    const zipBytes = await buildNativeZip([
      { name: "ok/file.txt", bytes: new TextEncoder().encode("hello"), compress: true },
      { name: "__proto__/polluted.txt", bytes: new TextEncoder().encode("bad"), compress: true },
      { name: "a/constructor/b.txt", bytes: new TextEncoder().encode("bad"), compress: false },
      { name: "a/prototype/b.txt", bytes: new TextEncoder().encode("bad"), compress: false },
      { name: "a/prototype.txt", bytes: new TextEncoder().encode("ok"), compress: false },
    ]);

    const entries = await unzipNative(zipBytes);
    expect(Object.getPrototypeOf(entries)).toBeNull();
    expect(Object.keys(entries)).toEqual(["ok/file.txt", "a/prototype.txt"]);
  });

  test("rejects deflated entries exceeding MAX_ENTRY_BYTES via streaming cap", async () => {
    const oversized = new Uint8Array(MAX_ENTRY_BYTES + 1024);
    const zipBytes = await buildNativeZip([{ name: "bomb.bin", bytes: oversized, compress: true }]);
    await expect(unzipNative(zipBytes)).rejects.toThrow(/exceeds limit/i);
  });
});
