import { describe, expect, test } from "bun:test";
import {
  isGenericBinaryMime,
  resolveImageMimeAndExt,
  sniffBlobBodyMime,
  sniffImageMimeFromBytes,
} from "@openrin/server/image-mime";

describe("image-mime helpers", () => {
  test("sniffImageMimeFromBytes detects PNG, JPEG, GIF, WebP, AVIF and ignores non-images", () => {
    expect(
      sniffImageMimeFromBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1])),
    ).toEqual({ mimeType: "image/png", ext: "png" });

    expect(sniffImageMimeFromBytes(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00]))).toEqual({
      mimeType: "image/jpeg",
      ext: "jpg",
    });

    expect(sniffImageMimeFromBytes(new TextEncoder().encode("GIF89a..."))).toEqual({
      mimeType: "image/gif",
      ext: "gif",
    });

    expect(sniffImageMimeFromBytes(new TextEncoder().encode("RIFF\x00\x00\x00\x00WEBP"))).toEqual({
      mimeType: "image/webp",
      ext: "webp",
    });

    expect(sniffImageMimeFromBytes(new TextEncoder().encode("\x00\x00\x00\x1cftypavif"))).toEqual({
      mimeType: "image/avif",
      ext: "avif",
    });

    expect(sniffImageMimeFromBytes(new Uint8Array([0x00, 0x01, 0x02, 0x03]))).toBeNull();
    expect(sniffImageMimeFromBytes(new TextEncoder().encode("<html></html>"))).toBeNull();
  });

  test("resolveImageMimeAndExt never emits octetstream and prefers magic bytes", () => {
    const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    expect(
      resolveImageMimeAndExt(jpegBytes, "application/octet-stream", "images/0001.octetstream"),
    ).toEqual({ mimeType: "image/jpeg", ext: "jpg" });

    expect(
      resolveImageMimeAndExt(null, "application/octet-stream", "images/0002.octetstream"),
    ).toEqual({ mimeType: "image/png", ext: "png" });

    expect(isGenericBinaryMime("application/octet-stream")).toBe(true);
    expect(isGenericBinaryMime("image/png")).toBe(false);
  });

  test("sniffBlobBodyMime peeks ReadableStream without losing leading bytes", async () => {
    const payload = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 8, 7, 6]);
    const stream = new ReadableStream<Uint8Array>({
      start(ctrl) {
        ctrl.enqueue(payload.subarray(0, 4));
        ctrl.enqueue(payload.subarray(4));
        ctrl.close();
      },
    });
    const sniffed = await sniffBlobBodyMime(stream);
    expect(sniffed.detected).toEqual({ mimeType: "image/png", ext: "png" });
    const collected = new Uint8Array(await new Response(sniffed.body as BodyInit).arrayBuffer());
    expect(collected).toEqual(payload);
  });
});
