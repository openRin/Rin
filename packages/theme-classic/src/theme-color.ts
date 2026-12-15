export interface ClassicPalette {
  theme: string;
  themeRgb: string;
  hover: string;
  active: string;
}

const DEFAULT_HEX = "#fc466b";
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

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
  const hex =
    typeof rawAccent === "string" && HEX_COLOR_RE.test(rawAccent.trim())
      ? rawAccent.trim().toLowerCase()
      : DEFAULT_HEX;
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
