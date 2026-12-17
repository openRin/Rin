export interface ClassicPalette {
  theme: string;
  themeRgb: string;
  hover: string;
  active: string;
}

const DEFAULT_HEX = "#fc466b";
const HEX6_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const HEX3_COLOR_RE = /^#[0-9a-fA-F]{3}$/;

function normalizeHex(rawAccent: unknown): string {
  if (typeof rawAccent !== "string") return DEFAULT_HEX;
  const trimmed = rawAccent.trim().toLowerCase();
  if (HEX6_COLOR_RE.test(trimmed)) return trimmed;
  if (HEX3_COLOR_RE.test(trimmed)) {
    return `#${trimmed[1]}${trimmed[1]}${trimmed[2]}${trimmed[2]}${trimmed[3]}${trimmed[3]}`;
  }
  return DEFAULT_HEX;
}

function clampChannel(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

function darkenHex(hex: string, factor: number): string {
  const r = Number.parseInt(hex.slice(1, 3), 16);
  const g = Number.parseInt(hex.slice(3, 5), 16);
  const b = Number.parseInt(hex.slice(5, 7), 16);
  const scale = Math.max(0, 1 - factor);
  const nr = clampChannel(r * scale);
  const ng = clampChannel(g * scale);
  const nb = clampChannel(b * scale);
  return `#${nr.toString(16).padStart(2, "0")}${ng.toString(16).padStart(2, "0")}${nb.toString(16).padStart(2, "0")}`;
}

export function resolveClassicPalette(rawAccent: unknown): ClassicPalette {
  const hex = normalizeHex(rawAccent);
  const r = Number.parseInt(hex.slice(1, 3), 16);
  const g = Number.parseInt(hex.slice(3, 5), 16);
  const b = Number.parseInt(hex.slice(5, 7), 16);
  return {
    theme: hex,
    themeRgb: `${r} ${g} ${b}`,
    hover: darkenHex(hex, 0.3),
    active: darkenHex(hex, 0.4),
  };
}
