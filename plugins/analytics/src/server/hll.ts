const HLL_P = 10;
const HLL_M = 1 << HLL_P; // 1024 registers
const HLL_ALPHA_M = 0.7213 / (1 + 1.079 / HLL_M);
const HLL_POW2_NEG_LUT = (() => {
  const lut = new Float64Array(64);
  for (let i = 0; i < 64; i += 1) {
    lut[i] = 2 ** -i;
  }
  return lut;
})();

function encodeBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
  }
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

function decodeBase64(encoded: string): Uint8Array {
  const registers = new Uint8Array(HLL_M);
  try {
    if (typeof Buffer !== "undefined") {
      const buf = Buffer.from(encoded, "base64");
      registers.set(buf.subarray(0, HLL_M));
      return registers;
    }
    const binary = atob(encoded);
    const len = Math.min(HLL_M, binary.length);
    for (let i = 0; i < len; i += 1) {
      registers[i] = binary.charCodeAt(i);
    }
  } catch {
    return registers;
  }
  return registers;
}

/**
 * Computes 32-bit FNV-1a hash splits or extracts 64-bit equivalent from SHA-256 hex.
 */
function parseHashHex(hashHex: string): { bucket: number; leadingZerosPlusOne: number } {
  // First 16 hex chars -> 64 bits split into bucket (10 bits) and remaining 54 bits
  const high32 = Number.parseInt(hashHex.slice(0, 8), 16) >>> 0;
  const low32 = Number.parseInt(hashHex.slice(8, 16), 16) >>> 0;
  const bucket = high32 >>> (32 - HLL_P);
  const remHigh = high32 & ((1 << (32 - HLL_P)) - 1);

  let zeros = 0;
  if (remHigh === 0) {
    zeros += 32 - HLL_P;
    zeros += Math.clz32(low32);
  } else {
    zeros += Math.clz32(remHigh) - HLL_P;
  }

  return {
    bucket,
    leadingZerosPlusOne: Math.min(255, zeros + 1),
  };
}

export class HyperLogLog {
  private readonly registers: Uint8Array;

  constructor(serialized?: string) {
    this.registers = serialized ? decodeBase64(serialized) : new Uint8Array(HLL_M);
  }

  addHashHex(hashHex: string): boolean {
    const normalized = hashHex.length >= 16 ? hashHex : hashHex.padEnd(16, "0");
    const { bucket, leadingZerosPlusOne } = parseHashHex(normalized);
    if (leadingZerosPlusOne > this.registers[bucket]!) {
      this.registers[bucket] = leadingZerosPlusOne;
      return true;
    }
    return false;
  }

  count(): number {
    let sum = 0;
    let zeroCount = 0;
    for (let i = 0; i < HLL_M; i += 1) {
      const val = this.registers[i]!;
      sum += val < 64 ? HLL_POW2_NEG_LUT[val]! : 2 ** -val;
      if (val === 0) {
        zeroCount += 1;
      }
    }

    let estimate = HLL_ALPHA_M * HLL_M * HLL_M * (1 / sum);
    if (estimate <= 2.5 * HLL_M && zeroCount > 0) {
      estimate = HLL_M * Math.log(HLL_M / zeroCount);
    }

    return Math.round(estimate);
  }

  serialize(): string {
    return encodeBase64(this.registers);
  }
}

export function estimateHllCount(serialized: string): number {
  if (!serialized) {
    return 0;
  }
  return new HyperLogLog(serialized).count();
}

export function updateHll(
  serialized: string,
  hashHex: string,
): { hll: string; estimate: number; changed: boolean } {
  const hll = new HyperLogLog(serialized);
  const changed = hll.addHashHex(hashHex);
  const estimate = hll.count();
  return {
    hll: changed ? hll.serialize() : serialized,
    estimate,
    changed,
  };
}

export function addToHll(serialized: string, hashHex: string): string {
  const hll = new HyperLogLog(serialized);
  const changed = hll.addHashHex(hashHex);
  return changed ? hll.serialize() : serialized;
}
