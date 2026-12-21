import { Buffer } from "node:buffer";

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

async function runCompressionStream(
  bytes: Uint8Array,
  stream: TransformStream<Uint8Array, Uint8Array>,
): Promise<Uint8Array> {
  const input = new Response(bytes as unknown as BodyInit).body!;
  const transformed = input.pipeThrough(stream);
  return new Uint8Array(await new Response(transformed).arrayBuffer());
}

export function compressDeflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
  if (bytes.byteLength === 0) return Promise.resolve(new Uint8Array(0));
  return runCompressionStream(
    bytes,
    new CompressionStream("deflate-raw") as unknown as TransformStream<Uint8Array, Uint8Array>,
  );
}

export const MAX_ZIP_ENTRIES = 20000;
export const MAX_ENTRY_BYTES = 32 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 96 * 1024 * 1024;

async function decompressDeflateRawLimited(
  bytes: Uint8Array,
  maxBytes: number,
): Promise<Uint8Array> {
  if (bytes.byteLength === 0) return new Uint8Array(0);
  const input = new Response(bytes as unknown as BodyInit).body!;
  const transformed = input.pipeThrough(
    new DecompressionStream("deflate-raw") as unknown as TransformStream<Uint8Array, Uint8Array>,
  );
  const reader = transformed.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error(`Invalid ZIP: decompressed entry exceeds limit (${maxBytes} bytes)`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

export function decompressDeflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
  return decompressDeflateRawLimited(bytes, MAX_ENTRY_BYTES);
}

const UTF8_FLAG = 0x0800;

interface CentralDirEntry {
  nameBytes: Uint8Array;
  method: number;
  crc: number;
  compressedSize: number;
  uncompressedSize: number;
  localOffset: number;
}

function buildLocalHeader(
  nameBytes: Uint8Array,
  method: number,
  crc: number,
  compressedSize: number,
  uncompressedSize: number,
): Uint8Array {
  const header = new Uint8Array(30 + nameBytes.length);
  const view = new DataView(header.buffer);
  view.setUint32(0, 0x04034b50, true);
  view.setUint16(4, 20, true);
  view.setUint16(6, UTF8_FLAG, true);
  view.setUint16(8, method, true);
  view.setUint16(10, 0, true);
  view.setUint16(12, 0x5421, true);
  view.setUint32(14, crc, true);
  view.setUint32(18, compressedSize, true);
  view.setUint32(22, uncompressedSize, true);
  view.setUint16(26, nameBytes.length, true);
  view.setUint16(28, 0, true);
  header.set(nameBytes, 30);
  return header;
}

function buildCentralDirectoryAndEocd(
  entries: readonly CentralDirEntry[],
  cdOffset: number,
): Uint8Array {
  let cdSize = 0;
  for (const e of entries) cdSize += 46 + e.nameBytes.length;

  const out = new Uint8Array(cdSize + 22);
  const view = new DataView(out.buffer);
  let pos = 0;
  for (const e of entries) {
    view.setUint32(pos, 0x02014b50, true);
    view.setUint16(pos + 4, 20, true);
    view.setUint16(pos + 6, 20, true);
    view.setUint16(pos + 8, UTF8_FLAG, true);
    view.setUint16(pos + 10, e.method, true);
    view.setUint16(pos + 12, 0, true);
    view.setUint16(pos + 14, 0x5421, true);
    view.setUint32(pos + 16, e.crc, true);
    view.setUint32(pos + 20, e.compressedSize, true);
    view.setUint32(pos + 24, e.uncompressedSize, true);
    view.setUint16(pos + 28, e.nameBytes.length, true);
    view.setUint16(pos + 30, 0, true);
    view.setUint16(pos + 32, 0, true);
    view.setUint16(pos + 34, 0, true);
    view.setUint16(pos + 36, 0, true);
    view.setUint32(pos + 38, 0, true);
    view.setUint32(pos + 42, e.localOffset, true);
    out.set(e.nameBytes, pos + 46);
    pos += 46 + e.nameBytes.length;
  }

  view.setUint32(pos, 0x06054b50, true);
  view.setUint16(pos + 4, 0, true);
  view.setUint16(pos + 6, 0, true);
  view.setUint16(pos + 8, entries.length, true);
  view.setUint16(pos + 10, entries.length, true);
  view.setUint32(pos + 12, cdSize, true);
  view.setUint32(pos + 16, cdOffset, true);
  view.setUint16(pos + 20, 0, true);
  return out;
}

export interface NativeZipWriter {
  writeDeflate(filename: string, bytes: Uint8Array): Promise<void>;
  writeStore(filename: string, bytes: Uint8Array): void;
  close(): void;
  abort(err: unknown): void;
}

export function createNativeZipStream(
  producer: (writer: NativeZipWriter) => Promise<void>,
): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const cdEntries: CentralDirEntry[] = [];
      let offset = 0;
      let closed = false;

      const emitEntry = (
        filename: string,
        method: number,
        raw: Uint8Array,
        payload: Uint8Array,
      ) => {
        if (closed) return;
        const nameBytes = Buffer.from(filename, "utf8");
        const crc = crc32(raw);
        const header = buildLocalHeader(nameBytes, method, crc, payload.byteLength, raw.byteLength);
        const localOffset = offset;
        controller.enqueue(header);
        if (payload.byteLength > 0) controller.enqueue(payload);
        offset += header.byteLength + payload.byteLength;
        cdEntries.push({
          nameBytes,
          method,
          crc,
          compressedSize: payload.byteLength,
          uncompressedSize: raw.byteLength,
          localOffset,
        });
      };

      const writer: NativeZipWriter = {
        async writeDeflate(filename, bytes) {
          const compressed = await compressDeflateRaw(bytes);
          emitEntry(filename, 8, bytes, compressed);
        },
        writeStore(filename, bytes) {
          emitEntry(filename, 0, bytes, bytes);
        },
        close() {
          if (closed) return;
          closed = true;
          controller.enqueue(buildCentralDirectoryAndEocd(cdEntries, offset));
          controller.close();
        },
        abort(err) {
          if (closed) return;
          closed = true;
          controller.error(err);
        },
      };

      try {
        await producer(writer);
      } catch (err) {
        writer.abort(err);
      }
    },
  });
}

export async function buildNativeZip(
  items: ReadonlyArray<{ name: string; bytes: Uint8Array; compress: boolean }>,
): Promise<Uint8Array> {
  const stream = createNativeZipStream(async (writer) => {
    for (const item of items) {
      if (item.compress) {
        await writer.writeDeflate(item.name, item.bytes);
      } else {
        writer.writeStore(item.name, item.bytes);
      }
    }
    writer.close();
  });
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

const FORBIDDEN_ZIP_SEGMENTS = new Set(["..", "__proto__", "constructor", "prototype"]);

function isSafeZipPath(name: string): boolean {
  if (!name || name.startsWith("/") || name.startsWith("\\")) return false;
  return !name.split(/[\\/]/).some((seg) => FORBIDDEN_ZIP_SEGMENTS.has(seg));
}

export async function unzipNative(
  zipBytes: Uint8Array,
  options?: { maxTotalBytes?: number },
): Promise<Record<string, Uint8Array>> {
  const len = zipBytes.byteLength;
  const maxTotalBytes = options?.maxTotalBytes ?? MAX_TOTAL_BYTES;
  if (len < 22) {
    throw new Error("Invalid ZIP: too small");
  }
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, len);

  let eocdOffset = -1;
  const minOffset = Math.max(0, len - 22 - 65535);
  for (let i = len - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error("Invalid ZIP: EOCD not found");
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  if (totalEntries > MAX_ZIP_ENTRIES) {
    throw new Error(`Invalid ZIP: too many entries (${totalEntries} > ${MAX_ZIP_ENTRIES})`);
  }
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  if (cdOffset + totalEntries * 46 > len) {
    throw new Error("Invalid ZIP: central directory out of bounds");
  }

  const entries: Record<string, Uint8Array> = Object.create(null);
  let totalBytes = 0;
  let pos = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (pos + 46 > len || view.getUint32(pos, true) !== 0x02014b50) {
      throw new Error("Invalid ZIP: malformed central directory");
    }
    const method = view.getUint16(pos + 10, true);
    const compressedSize = view.getUint32(pos + 20, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localOffset = view.getUint32(pos + 42, true);

    const name = Buffer.from(zipBytes.subarray(pos + 46, pos + 46 + nameLen)).toString("utf8");
    pos += 46 + nameLen + extraLen + commentLen;

    if (!isSafeZipPath(name) || name.endsWith("/")) {
      continue;
    }
    if (localOffset + 30 > len || view.getUint32(localOffset, true) !== 0x04034b50) {
      throw new Error("Invalid ZIP: malformed local header");
    }
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > len) {
      throw new Error("Invalid ZIP: entry data out of bounds");
    }
    const remainingTotal = maxTotalBytes - totalBytes;
    const entryLimit = Math.min(MAX_ENTRY_BYTES, remainingTotal);
    if (entryLimit < 0) {
      throw new Error(
        `Invalid ZIP: total uncompressed size exceeds limit (${maxTotalBytes} bytes)`,
      );
    }
    const payload = zipBytes.subarray(dataStart, dataEnd);
    let data: Uint8Array;
    if (method === 0) {
      if (payload.byteLength > MAX_ENTRY_BYTES) {
        throw new Error(`Invalid ZIP: entry exceeds size limit (${MAX_ENTRY_BYTES} bytes)`);
      }
      // Zero-copy view for stored entries (no second buffer allocated)
      data = payload;
    } else if (method === 8) {
      data = await decompressDeflateRawLimited(payload, entryLimit);
      totalBytes += data.byteLength;
    } else {
      throw new Error(`Unsupported ZIP compression method: ${method}`);
    }
    entries[name] = data;
  }

  return entries;
}
