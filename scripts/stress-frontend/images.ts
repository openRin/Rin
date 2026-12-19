import type { IncomingMessage, ServerResponse } from "node:http";

export const GIANT_RAW_BYTES = 200 * 1024 * 1024; // 200 MiB
export const UNVARIED_LAZY_BYTES = 20 * 1024 * 1024; // 20 MiB
export const HERO_COVER_BYTES = 60 * 1024; // 60 KiB

export const VARIANT_BYTE_SIZES: Record<number, number> = {
  480: 40 * 1024,
  768: 80 * 1024,
  1200: 150 * 1024,
};

// Valid 8x8 RGB PNG header (268 bytes). Using 8x8 instead of 1x1 prevents
// srcset density-corrected naturalWidth from rounding down to 0 on narrow
// viewports (e.g. Math.floor(1 / (480 / 390)) === 0). Trailing pattern bytes
// after IEND are ignored by image decoders while Content-Length forces full transfer.
const PNG_SIGNATURE = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_IEND = Uint8Array.from([
  0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);
const SYNTHETIC_PNG_SIZE = 8;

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

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i += 1) {
    chunk[4 + i] = type.charCodeAt(i);
  }
  chunk.set(data, 8);
  view.setUint32(8 + data.length, crc32(chunk, 4, 4 + data.length), false);
  return chunk;
}

function makeSolidPngHeader(r: number, g: number, b: number): Uint8Array {
  const size = SYNTHETIC_PNG_SIZE;
  const ihdrData = new Uint8Array(13);
  const ihdrView = new DataView(ihdrData.buffer);
  ihdrView.setUint32(0, size, false);
  ihdrView.setUint32(4, size, false);
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 2; // RGB color type
  const ihdr = makePngChunk("IHDR", ihdrData);

  // Uncompressed scanlines: filter byte (0) + RGB pixels per row.
  const rowStride = 1 + size * 3;
  const raw = new Uint8Array(size * rowStride);
  const rr = r & 0xff;
  const gg = g & 0xff;
  const bb = b & 0xff;
  for (let y = 0; y < size; y += 1) {
    const rowStart = y * rowStride;
    raw[rowStart] = 0x00;
    for (let x = 0; x < size; x += 1) {
      const px = rowStart + 1 + x * 3;
      raw[px] = rr;
      raw[px + 1] = gg;
      raw[px + 2] = bb;
    }
  }

  let s1 = 1;
  let s2 = 0;
  for (const byte of raw) {
    s1 = (s1 + byte) % 65521;
    s2 = (s2 + s1) % 65521;
  }
  const adler = ((s2 << 16) | s1) >>> 0;
  const len = raw.length;
  const nlen = ~len & 0xffff;
  const zlib = new Uint8Array(2 + 5 + len + 4);
  zlib[0] = 0x78; // CMF
  zlib[1] = 0x01; // FLG (no compression, check bits valid)
  zlib[2] = 0x01; // BFINAL=1, BTYPE=00 (stored)
  zlib[3] = len & 0xff;
  zlib[4] = (len >>> 8) & 0xff;
  zlib[5] = nlen & 0xff;
  zlib[6] = (nlen >>> 8) & 0xff;
  zlib.set(raw, 7);
  const zView = new DataView(zlib.buffer);
  zView.setUint32(7 + len, adler, false);
  const idat = makePngChunk("IDAT", zlib);

  const out = new Uint8Array(PNG_SIGNATURE.length + ihdr.length + idat.length + PNG_IEND.length);
  let pos = 0;
  out.set(PNG_SIGNATURE, pos);
  pos += PNG_SIGNATURE.length;
  out.set(ihdr, pos);
  pos += ihdr.length;
  out.set(idat, pos);
  pos += idat.length;
  out.set(PNG_IEND, pos);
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
