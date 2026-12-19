import type { IncomingMessage, ServerResponse } from "node:http";

export const GIANT_RAW_BYTES = 200 * 1024 * 1024; // 200 MiB
export const UNVARIED_LAZY_BYTES = 20 * 1024 * 1024; // 20 MiB
export const HERO_COVER_BYTES = 60 * 1024; // 60 KiB

export const VARIANT_BYTE_SIZES: Record<number, number> = {
  480: 40 * 1024,
  768: 80 * 1024,
  1200: 150 * 1024,
};

// Valid 1x1 RGB PNG (67 bytes). Trailing zero/pattern bytes after IEND are
// ignored by image decoders while HTTP Content-Length forces full transfer.
const VALID_1X1_PNG = Uint8Array.from([
  0x89,
  0x50,
  0x4e,
  0x47,
  0x0d,
  0x0a,
  0x1a,
  0x0a, // signature
  0x00,
  0x00,
  0x00,
  0x0d,
  0x49,
  0x48,
  0x44,
  0x52, // IHDR length + type
  0x00,
  0x00,
  0x00,
  0x01,
  0x00,
  0x00,
  0x00,
  0x01, // 1x1
  0x08,
  0x02,
  0x00,
  0x00,
  0x00,
  0x90,
  0x77,
  0x53,
  0xde, // RGB8 + CRC
  0x00,
  0x00,
  0x00,
  0x0c,
  0x49,
  0x44,
  0x41,
  0x54, // IDAT length + type
  0x08,
  0xd7,
  0x63,
  0x78,
  0xcf,
  0xc0,
  0x00,
  0x00,
  0x00,
  0x03,
  0x00,
  0x01, // zlib pixel
  0x5e,
  0x6b,
  0x7c,
  0xa8, // IDAT CRC (recomputed below if needed)
  0x00,
  0x00,
  0x00,
  0x00,
  0x49,
  0x45,
  0x4e,
  0x44,
  0xae,
  0x42,
  0x60,
  0x82, // IEND
]);

function crc32(bytes: Uint8Array, start: number, length: number): number {
  let crc = 0xffffffff;
  for (let i = start; i < start + length; i += 1) {
    crc ^= bytes[i] ?? 0;
    for (let b = 0; b < 8; b += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makeSolidPngHeader(r: number, g: number, b: number): Uint8Array {
  const png = new Uint8Array(VALID_1X1_PNG.length);
  png.set(VALID_1X1_PNG);
  // Compute uncompressed zlib stored block (type 0) for 1x1 RGB (4 bytes: filter 0 + r,g,b)
  const raw = Uint8Array.from([0x00, r & 0xff, g & 0xff, b & 0xff]);
  // Build minimal valid zlib stream with stored DEFLATE block + Adler-32
  let s1 = 1;
  let s2 = 0;
  for (const byte of raw) {
    s1 = (s1 + byte) % 65521;
    s2 = (s2 + s1) % 65521;
  }
  const adler = ((s2 << 16) | s1) >>> 0;
  const zlib = Uint8Array.from([
    0x78,
    0x01, // CMF/FLG (no compression, check bits valid)
    0x01, // BFINAL=1, BTYPE=00 (stored)
    0x04,
    0x00, // LEN = 4
    0xfb,
    0xff, // NLEN = ~4
    raw[0],
    raw[1],
    raw[2],
    raw[3],
    (adler >>> 24) & 0xff,
    (adler >>> 16) & 0xff,
    (adler >>> 8) & 0xff,
    adler & 0xff,
  ]);
  const out = new Uint8Array(8 + 25 + 12 + zlib.length + 12);
  let pos = 0;
  // Signature + IHDR (identical 1x1 RGB8)
  out.set(VALID_1X1_PNG.subarray(0, 33), pos);
  pos += 33;
  // IDAT chunk
  const idatView = new DataView(out.buffer, pos, 8 + zlib.length + 4);
  idatView.setUint32(0, zlib.length, false);
  out[pos + 4] = 0x49; // I
  out[pos + 5] = 0x44; // D
  out[pos + 6] = 0x41; // A
  out[pos + 7] = 0x54; // T
  out.set(zlib, pos + 8);
  const idatCrc = crc32(out, pos + 4, 4 + zlib.length);
  idatView.setUint32(8 + zlib.length, idatCrc, false);
  pos += 8 + zlib.length + 4;
  // IEND chunk
  out.set(VALID_1X1_PNG.subarray(VALID_1X1_PNG.length - 12), pos);
  return out;
}

const STREAM_CHUNK_SIZE = 64 * 1024;
const FILL_CHUNK = new Uint8Array(STREAM_CHUNK_SIZE);
for (let i = 0; i < FILL_CHUNK.length; i += 1) {
  FILL_CHUNK[i] = i & 0xff;
}

const HEADER_CACHE = new Map<string, Uint8Array>();

function getHeaderForSeed(seed: number): Uint8Array {
  const key = String(seed % 16);
  const cached = HEADER_CACHE.get(key);
  if (cached) return cached;
  const r = 90 + ((seed * 37) % 120);
  const g = 110 + ((seed * 53) % 110);
  const b = 130 + ((seed * 71) % 100);
  const header = makeSolidPngHeader(r, g, b);
  HEADER_CACHE.set(key, header);
  return header;
}

export function resolveSyntheticImageSpec(
  pathname: string,
  searchParams: URLSearchParams,
): { totalBytes: number; seed: number; label: string } | null {
  const giantMatch = pathname.match(/^\/stress-media\/giant-200mb-(\d+)\.png$/);
  if (giantMatch) {
    const idx = Number.parseInt(giantMatch[1] ?? "0", 10);
    const wParam = searchParams.get("w");
    if (wParam) {
      const w = Number.parseInt(wParam, 10);
      const variantSize = VARIANT_BYTE_SIZES[w];
      if (variantSize) {
        return { totalBytes: variantSize, seed: idx + w, label: `giant-variant-w${w}` };
      }
      return null;
    }
    return { totalBytes: GIANT_RAW_BYTES, seed: idx, label: "giant-raw" };
  }

  if (pathname === "/stress-media/unvaried-lazy-20mb.png") {
    return { totalBytes: UNVARIED_LAZY_BYTES, seed: 99, label: "unvaried-lazy-20mb" };
  }

  if (pathname === "/stress-media/hero-cover.png") {
    const card = Number.parseInt(searchParams.get("card") ?? "0", 10) || 0;
    return { totalBytes: HERO_COVER_BYTES, seed: 200 + card, label: "hero-cover" };
  }

  return null;
}

function pumpSliceToResponse(
  res: ServerResponse,
  header: Uint8Array,
  start: number,
  endInclusive: number,
): void {
  let offset = start;
  let aborted = false;

  const onClose = () => {
    aborted = true;
  };
  res.once("close", onClose);

  const writeNext = () => {
    while (!aborted && !res.destroyed && offset <= endInclusive) {
      let chunk: Uint8Array;
      if (offset < header.length) {
        const takeEnd = Math.min(header.length - 1, endInclusive);
        chunk = header.subarray(offset, takeEnd + 1);
        offset = takeEnd + 1;
      } else {
        const remaining = endInclusive - offset + 1;
        const chunkLen = Math.min(STREAM_CHUNK_SIZE, remaining);
        chunk = chunkLen === STREAM_CHUNK_SIZE ? FILL_CHUNK : FILL_CHUNK.subarray(0, chunkLen);
        offset += chunkLen;
      }
      const ok = res.write(chunk);
      if (!ok) {
        res.once("drain", writeNext);
        return;
      }
    }
    res.off("close", onClose);
    if (!aborted && !res.destroyed) {
      res.end();
    }
  };

  writeNext();
}

export function writeSyntheticImageResponse(
  req: IncomingMessage,
  res: ServerResponse,
  totalBytes: number,
  seed: number,
): void {
  const header = getHeaderForSeed(seed);
  const baseHeaders: Record<string, string> = {
    "Content-Type": "image/png",
    "Accept-Ranges": "bytes",
    "Cache-Control": "public, max-age=3600",
    "X-Stress-Synthetic-Bytes": String(totalBytes),
  };

  if (req.method === "HEAD") {
    res.writeHead(200, { ...baseHeaders, "Content-Length": String(totalBytes) });
    res.end();
    return;
  }

  const rangeHeader = req.headers.range;
  if (typeof rangeHeader === "string" && rangeHeader.length > 0) {
    const match = rangeHeader.match(/^bytes=(\d*)-(\d*)$/);
    if (!match) {
      res.writeHead(416, { "Content-Range": `bytes */${totalBytes}` });
      res.end("Invalid Range");
      return;
    }
    const start = match[1] ? Number.parseInt(match[1], 10) : 0;
    const end = match[2] ? Math.min(totalBytes - 1, Number.parseInt(match[2], 10)) : totalBytes - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= totalBytes) {
      res.writeHead(416, { "Content-Range": `bytes */${totalBytes}` });
      res.end("Range Not Satisfiable");
      return;
    }
    const length = end - start + 1;
    res.writeHead(206, {
      ...baseHeaders,
      "Content-Range": `bytes ${start}-${end}/${totalBytes}`,
      "Content-Length": String(length),
    });
    pumpSliceToResponse(res, header, start, end);
    return;
  }

  res.writeHead(200, { ...baseHeaders, "Content-Length": String(totalBytes) });
  pumpSliceToResponse(res, header, 0, totalBytes - 1);
}
