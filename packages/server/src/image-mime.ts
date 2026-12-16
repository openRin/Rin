export interface DetectedImageFormat {
  mimeType: string;
  ext: string;
}

const GENERIC_BINARY_MIMES = new Set([
  "",
  "application/octet-stream",
  "binary/octet-stream",
  "application/binary",
]);

const MIME_TO_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
  "image/bmp": "bmp",
  "image/x-icon": "ico",
  "image/vnd.microsoft.icon": "ico",
  "image/svg+xml": "svg",
};

const EXT_TO_FORMAT: Record<string, DetectedImageFormat> = {
  png: { mimeType: "image/png", ext: "png" },
  jpg: { mimeType: "image/jpeg", ext: "jpg" },
  jpeg: { mimeType: "image/jpeg", ext: "jpg" },
  webp: { mimeType: "image/webp", ext: "webp" },
  gif: { mimeType: "image/gif", ext: "gif" },
  avif: { mimeType: "image/avif", ext: "avif" },
  bmp: { mimeType: "image/bmp", ext: "bmp" },
  ico: { mimeType: "image/x-icon", ext: "ico" },
};

export function isGenericBinaryMime(mime: string | null | undefined): boolean {
  const base = mime?.split(";")[0]?.trim().toLowerCase() ?? "";
  return GENERIC_BINARY_MIMES.has(base);
}

export function mimeToSafeImageExt(mime: string | null | undefined): string | null {
  const base = mime?.split(";")[0]?.trim().toLowerCase() ?? "";
  return MIME_TO_EXT[base] ?? null;
}

function asciiAt(bytes: Uint8Array, offset: number, len: number): string {
  if (bytes.byteLength < offset + len) return "";
  let out = "";
  for (let i = 0; i < len; i += 1) {
    out += String.fromCharCode(bytes[offset + i]!);
  }
  return out;
}

export function sniffImageMimeFromBytes(bytes: Uint8Array): DetectedImageFormat | null {
  const len = bytes.byteLength;
  if (len < 2) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    len >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { mimeType: "image/png", ext: "png" };
  }

  // JPEG: FF D8 FF
  if (len >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { mimeType: "image/jpeg", ext: "jpg" };
  }

  // GIF: GIF87a / GIF89a
  if (len >= 6) {
    const hdr = asciiAt(bytes, 0, 6);
    if (hdr === "GIF87a" || hdr === "GIF89a") {
      return { mimeType: "image/gif", ext: "gif" };
    }
  }

  // WebP: RIFF....WEBP
  if (len >= 12 && asciiAt(bytes, 0, 4) === "RIFF" && asciiAt(bytes, 8, 4) === "WEBP") {
    return { mimeType: "image/webp", ext: "webp" };
  }

  // AVIF: ....ftypavif / ....ftypavis
  if (len >= 12 && asciiAt(bytes, 4, 4) === "ftyp") {
    const brand = asciiAt(bytes, 8, 4);
    if (brand === "avif" || brand === "avis") {
      return { mimeType: "image/avif", ext: "avif" };
    }
  }

  // BMP: BM
  if (bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return { mimeType: "image/bmp", ext: "bmp" };
  }

  // ICO: 00 00 01 00
  if (
    len >= 4 &&
    bytes[0] === 0x00 &&
    bytes[1] === 0x00 &&
    bytes[2] === 0x01 &&
    bytes[3] === 0x00
  ) {
    return { mimeType: "image/x-icon", ext: "ico" };
  }

  return null;
}

export function resolveImageMimeAndExt(
  bytes: Uint8Array | null,
  declaredMime?: string | null,
  pathOrUrl?: string | null,
): DetectedImageFormat {
  if (bytes && bytes.byteLength > 0) {
    const sniffed = sniffImageMimeFromBytes(bytes);
    if (sniffed) return sniffed;
  }

  const baseDeclared = declaredMime?.split(";")[0]?.trim().toLowerCase() ?? "";
  const declaredExt = mimeToSafeImageExt(baseDeclared);
  if (declaredExt) {
    return {
      mimeType: baseDeclared === "image/jpg" ? "image/jpeg" : baseDeclared,
      ext: declaredExt,
    };
  }

  if (pathOrUrl) {
    const cleanPath = pathOrUrl.split(/[?#]/)[0] ?? "";
    const extMatch = cleanPath.match(/\.([a-z0-9]+)$/i);
    const ext = extMatch?.[1]?.toLowerCase() ?? "";
    if (ext && ext in EXT_TO_FORMAT) {
      return EXT_TO_FORMAT[ext]!;
    }
  }

  return { mimeType: "image/png", ext: "png" };
}

function concatUint8Arrays(chunks: readonly Uint8Array[], totalLength: number): Uint8Array {
  if (chunks.length === 1) return chunks[0]!;
  const out = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export async function sniffBlobBodyMime(
  body: ReadableStream<Uint8Array> | Uint8Array | null,
): Promise<{
  body: ReadableStream<Uint8Array> | Uint8Array | null;
  detected: DetectedImageFormat | null;
}> {
  if (!body) {
    return { body, detected: null };
  }
  if (body instanceof Uint8Array) {
    return { body, detected: sniffImageMimeFromBytes(body) };
  }
  if (typeof body.getReader !== "function") {
    return { body, detected: null };
  }

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let done = false;

  while (total < 16) {
    const step = await reader.read();
    if (step.done) {
      done = true;
      break;
    }
    if (step.value && step.value.byteLength > 0) {
      chunks.push(step.value);
      total += step.value.byteLength;
    }
  }

  const headBytes = concatUint8Arrays(chunks, total);
  const detected = sniffImageMimeFromBytes(headBytes);

  if (done) {
    return { body: headBytes, detected };
  }

  const reassembled = new ReadableStream<Uint8Array>({
    start(ctrl) {
      if (headBytes.byteLength > 0) {
        ctrl.enqueue(headBytes);
      }
    },
    async pull(ctrl) {
      const step = await reader.read();
      if (step.done) {
        ctrl.close();
      } else if (step.value && step.value.byteLength > 0) {
        ctrl.enqueue(step.value);
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });

  return { body: reassembled, detected };
}
