const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const INTEGER_ZERO = "a0";
const SMALLEST_INTEGER = `A${"0".repeat(26)}`;

function getIntegerLength(head: string): number {
  if (head >= "a" && head <= "z") {
    return head.charCodeAt(0) - 97 + 2;
  }
  if (head >= "A" && head <= "Z") {
    return 90 - head.charCodeAt(0) + 2;
  }
  throw new Error(`Invalid order key head: ${head}`);
}

function getIntegerPart(key: string): string {
  const len = getIntegerLength(key[0] ?? "");
  if (len > key.length) {
    throw new Error(`Invalid order key: ${key}`);
  }
  return key.slice(0, len);
}

export function isValidOrderKey(key: string): boolean {
  if (!key || key === SMALLEST_INTEGER) return false;
  const head = key[0]!;
  if (!((head >= "a" && head <= "z") || (head >= "A" && head <= "Z"))) return false;
  const len = getIntegerLength(head);
  if (key.length < len) return false;
  if (key.length > len && key.endsWith("0")) return false;
  for (let i = 1; i < key.length; i += 1) {
    if (!BASE62.includes(key[i]!)) return false;
  }
  return true;
}

function incrementInteger(x: string): string | null {
  const head = x[0]!;
  const digs = x.slice(1).split("");
  let carry = true;
  for (let i = digs.length - 1; carry && i >= 0; i -= 1) {
    const d = BASE62.indexOf(digs[i]!) + 1;
    if (d === BASE62.length) {
      digs[i] = "0";
    } else {
      digs[i] = BASE62[d]!;
      carry = false;
    }
  }
  if (!carry) return head + digs.join("");
  if (head === "Z") return INTEGER_ZERO;
  if (head === "z") return null;
  const nextHead = String.fromCharCode(head.charCodeAt(0) + 1);
  if (nextHead > "a") digs.push("0");
  else digs.pop();
  return nextHead + digs.join("");
}

function decrementInteger(x: string): string | null {
  const head = x[0]!;
  const digs = x.slice(1).split("");
  let borrow = true;
  for (let i = digs.length - 1; borrow && i >= 0; i -= 1) {
    const d = BASE62.indexOf(digs[i]!) - 1;
    if (d === -1) {
      digs[i] = "z";
    } else {
      digs[i] = BASE62[d]!;
      borrow = false;
    }
  }
  if (!borrow) return head + digs.join("");
  if (head === "a") return "Zz";
  if (head === "A") return null;
  const prevHead = String.fromCharCode(head.charCodeAt(0) - 1);
  if (prevHead < "Z") digs.push("z");
  else digs.pop();
  return prevHead + digs.join("");
}

function midpoint(a: string, b: string | null): string {
  if (b !== null) {
    let n = 0;
    while ((a[n] ?? "0") === b[n]) n += 1;
    if (n > 0) return b.slice(0, n) + midpoint(a.slice(n), b.slice(n));
  }
  const digitA = a ? BASE62.indexOf(a[0]!) : 0;
  const digitB = b ? BASE62.indexOf(b[0]!) : BASE62.length;
  if (digitB - digitA > 1) {
    return BASE62[Math.round(0.5 * (digitA + digitB))]!;
  }
  if (b && b.length > 1) return b.slice(0, 1);
  return BASE62[digitA]! + midpoint(a.slice(1), null);
}

export function generateKeyBetween(a: string | null, b: string | null): string {
  if (a !== null && !isValidOrderKey(a)) throw new Error(`Invalid lower key: ${a}`);
  if (b !== null && !isValidOrderKey(b)) throw new Error(`Invalid upper key: ${b}`);
  if (a !== null && b !== null && a >= b) {
    throw new Error(`Lower key (${a}) must be strictly less than upper key (${b})`);
  }
  if (a === null) {
    if (b === null) return INTEGER_ZERO;
    const ib = getIntegerPart(b);
    const fb = b.slice(ib.length);
    if (ib === SMALLEST_INTEGER) return ib + midpoint("", fb);
    if (ib < b) return ib;
    const dec = decrementInteger(ib);
    if (dec === null) throw new Error("Cannot decrement smallest integer key");
    return dec;
  }
  if (b === null) {
    const ia = getIntegerPart(a);
    const fa = a.slice(ia.length);
    const inc = incrementInteger(ia);
    return inc === null ? ia + midpoint(fa, null) : inc;
  }
  const ia = getIntegerPart(a);
  const fa = a.slice(ia.length);
  const ib = getIntegerPart(b);
  const fb = b.slice(ib.length);
  if (ia === ib) return ia + midpoint(fa, fb);
  const inc = incrementInteger(ia);
  if (inc === null) throw new Error("Cannot increment largest integer key");
  return inc < b ? inc : ia + midpoint(fa, null);
}

export function generateNKeysBetween(a: string | null, b: string | null, n: number): string[] {
  if (n <= 0) return [];
  if (n === 1) return [generateKeyBetween(a, b)];
  if (b === null) {
    const out: string[] = [];
    let cur = a;
    for (let i = 0; i < n; i += 1) {
      cur = generateKeyBetween(cur, null);
      out.push(cur);
    }
    return out;
  }
  if (a === null) {
    const out: string[] = [];
    let cur: string | null = b;
    for (let i = 0; i < n; i += 1) {
      cur = generateKeyBetween(null, cur);
      out.push(cur);
    }
    return out.reverse();
  }
  const mid = Math.floor(n / 2);
  const c = generateKeyBetween(a, b);
  return [...generateNKeysBetween(a, c, mid), c, ...generateNKeysBetween(c, b, n - mid - 1)];
}
