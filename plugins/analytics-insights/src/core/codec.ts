export const PAYLOAD_VERSION = 1;

export type RollupSectionMap = Map<number, Map<number, number>>;

export interface RollupBucketData {
  visits: number;
  comments: number;
  sections: RollupSectionMap;
}

export function makeSectionTag(dimension: number, metric: number): number {
  return ((dimension & 0x7f) << 1) | (metric & 1);
}

export function splitSectionTag(tag: number): { dimension: number; metric: number } {
  return { dimension: tag >> 1, metric: tag & 1 };
}

export function toPayloadBytes(raw: unknown): Uint8Array {
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (ArrayBuffer.isView(raw)) {
    return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  }
  if (Array.isArray(raw)) {
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) {
      out[i] = Number(raw[i] ?? 0) & 0xff;
    }
    return out;
  }
  return new Uint8Array(0);
}

function writeVarint(out: number[], value: number): void {
  let v = value >= 0 ? Math.floor(value) : 0;
  while (v >= 0x80) {
    out.push((v & 0x7f) | 0x80);
    v = Math.floor(v / 128);
  }
  out.push(v);
}

function readVarint(
  bytes: Uint8Array,
  offset: number,
  limit = bytes.length,
): { value: number; next: number } | null {
  let value = 0;
  let multiplier = 1;
  let pos = offset;
  while (pos < limit) {
    const byte = bytes[pos]!;
    pos += 1;
    value += (byte & 0x7f) * multiplier;
    if ((byte & 0x80) === 0) {
      return { value, next: pos };
    }
    multiplier *= 128;
    if (multiplier > Number.MAX_SAFE_INTEGER) {
      return null;
    }
  }
  return null;
}

export function encodeRollupPayload(
  sections: ReadonlyMap<number, ReadonlyMap<number, number>>,
): Uint8Array {
  const out: number[] = [PAYLOAD_VERSION];
  const tags = [...sections.keys()].sort((a, b) => a - b);

  for (const tag of tags) {
    const entries = sections.get(tag);
    if (!entries || entries.size === 0) continue;

    const sorted: Array<[number, number]> = [];
    for (const [keyId, count] of entries) {
      if (count > 0 && keyId >= 0) {
        sorted.push([Math.floor(keyId), Math.floor(count)]);
      }
    }
    if (sorted.length === 0) continue;
    sorted.sort((a, b) => a[0] - b[0]);

    const body: number[] = [];
    writeVarint(body, sorted.length);
    let prevKeyId = 0;
    for (const [keyId, count] of sorted) {
      writeVarint(body, keyId - prevKeyId);
      writeVarint(body, count);
      prevKeyId = keyId;
    }

    out.push(tag & 0xff);
    writeVarint(out, body.length);
    for (let i = 0; i < body.length; i += 1) {
      out.push(body[i]!);
    }
  }

  return Uint8Array.from(out);
}

function readSectionEntries(
  bytes: Uint8Array,
  start: number,
  end: number,
  onEntry: (keyId: number, count: number) => void,
): boolean {
  const countRes = readVarint(bytes, start, end);
  if (!countRes) return false;
  let pos = countRes.next;
  let prevKeyId = 0;
  for (let i = 0; i < countRes.value; i += 1) {
    const deltaRes = readVarint(bytes, pos, end);
    if (!deltaRes) return false;
    const valRes = readVarint(bytes, deltaRes.next, end);
    if (!valRes) return false;
    const keyId = prevKeyId + deltaRes.value;
    prevKeyId = keyId;
    if (valRes.value > 0) {
      onEntry(keyId, valRes.value);
    }
    pos = valRes.next;
  }
  return true;
}

export function decodeRollupDimension(
  raw: unknown,
  dimension: number,
  onEntry: (metric: number, keyId: number, count: number) => void,
): void {
  const bytes = toPayloadBytes(raw);
  if (bytes.length < 1 || bytes[0] !== PAYLOAD_VERSION) return;

  let pos = 1;
  while (pos < bytes.length) {
    const tag = bytes[pos]!;
    pos += 1;
    const lenRes = readVarint(bytes, pos, bytes.length);
    if (!lenRes) return;
    const sectionStart = lenRes.next;
    const sectionEnd = sectionStart + lenRes.value;
    if (sectionEnd > bytes.length) return;

    const { dimension: secDim, metric } = splitSectionTag(tag);
    if (secDim === dimension) {
      if (!readSectionEntries(bytes, sectionStart, sectionEnd, (k, c) => onEntry(metric, k, c))) {
        return;
      }
    }
    pos = sectionEnd;
  }
}

export function decodeRollupAll(raw: unknown): RollupSectionMap {
  const sections: RollupSectionMap = new Map();
  const bytes = toPayloadBytes(raw);
  if (bytes.length < 1 || bytes[0] !== PAYLOAD_VERSION) return sections;

  let pos = 1;
  while (pos < bytes.length) {
    const tag = bytes[pos]!;
    pos += 1;
    const lenRes = readVarint(bytes, pos, bytes.length);
    if (!lenRes) return sections;
    const sectionStart = lenRes.next;
    const sectionEnd = sectionStart + lenRes.value;
    if (sectionEnd > bytes.length) return sections;

    const target = new Map<number, number>();
    if (
      !readSectionEntries(bytes, sectionStart, sectionEnd, (k, c) =>
        target.set(k, (target.get(k) ?? 0) + c),
      )
    ) {
      return sections;
    }
    if (target.size > 0) {
      const existing = sections.get(tag);
      if (existing) {
        for (const [k, c] of target) existing.set(k, (existing.get(k) ?? 0) + c);
      } else {
        sections.set(tag, target);
      }
    }
    pos = sectionEnd;
  }
  return sections;
}

export function collectPayloadDictIds(raw: unknown, out: Set<number>): void {
  const bytes = toPayloadBytes(raw);
  if (bytes.length < 1 || bytes[0] !== PAYLOAD_VERSION) return;

  let pos = 1;
  while (pos < bytes.length) {
    pos += 1;
    const lenRes = readVarint(bytes, pos, bytes.length);
    if (!lenRes) return;
    const sectionStart = lenRes.next;
    const sectionEnd = sectionStart + lenRes.value;
    if (sectionEnd > bytes.length) return;
    if (
      !readSectionEntries(bytes, sectionStart, sectionEnd, (k) => {
        if (k > 0) out.add(k);
      })
    ) {
      return;
    }
    pos = sectionEnd;
  }
}

export function mergeSectionMaps(
  target: RollupSectionMap,
  source: ReadonlyMap<number, ReadonlyMap<number, number>>,
): void {
  for (const [tag, entries] of source) {
    let dest = target.get(tag);
    if (!dest) {
      dest = new Map();
      target.set(tag, dest);
    }
    for (const [keyId, count] of entries) {
      if (count > 0) {
        dest.set(keyId, (dest.get(keyId) ?? 0) + count);
      }
    }
  }
}

export function foldSectionCardinality(map: Map<number, number>, cap: number): number {
  const nonOther: Array<[number, number]> = [];
  for (const [keyId, count] of map) {
    if (keyId > 0 && count > 0) {
      nonOther.push([keyId, count]);
    }
  }
  if (nonOther.length <= cap) return 0;

  nonOther.sort((a, b) => (b[1] !== a[1] ? b[1] - a[1] : a[0] - b[0]));
  const tail = nonOther.slice(cap);
  let foldedCount = 0;
  let otherSum = map.get(0) ?? 0;
  for (const [keyId, count] of tail) {
    map.delete(keyId);
    otherSum += count;
    foldedCount += 1;
  }
  if (otherSum > 0) {
    map.set(0, otherSum);
  }
  return foldedCount;
}
