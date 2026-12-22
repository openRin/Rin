export interface ClassicPalette {
  theme: string;
  themeRgb: string;
  hover: string;
  active: string;
  text: string;
  solid: string;
  solidForeground: string;
  darkText: string;
  darkSolid: string;
  darkThemeRgb: string;
  darkSolidForeground: string;
  darkHover: string;
  darkActive: string;
}

const DEFAULT_HEX = "#fc466b";
const DEFAULT_LIGHT_TEXT = "#c81e51";
const DEFAULT_LIGHT_SOLID = "#c81e51";
const DEFAULT_DARK_SOLID = "#ff7491";
const DEFAULT_DARK_TEXT = "#ff8aa3";
const DEFAULT_DARK_HOVER = "#ff8aa3";
const DEFAULT_DARK_ACTIVE = "#ffa1b5";

const HEX6_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const HEX3_COLOR_RE = /^#[0-9a-fA-F]{3}$/;

type Rgb = readonly [number, number, number];

const WHITE_RGB: Rgb = [255, 255, 255];
const DARK_FG_RGB: Rgb = [23, 23, 23];
const DARK_SURFACE_RGB: Rgb = [51, 51, 51];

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

function hexToRgb(hex: string): Rgb {
  return [
    Number.parseInt(hex.slice(1, 3), 16),
    Number.parseInt(hex.slice(3, 5), 16),
    Number.parseInt(hex.slice(5, 7), 16),
  ];
}

function rgbToHex([r, g, b]: Rgb): string {
  return `#${clampChannel(r).toString(16).padStart(2, "0")}${clampChannel(g).toString(16).padStart(2, "0")}${clampChannel(b).toString(16).padStart(2, "0")}`;
}

function relativeLuminance([r, g, b]: Rgb): number {
  const channel = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export function getContrastRatio(hexA: string, hexB: string): number {
  const la = relativeLuminance(hexToRgb(hexA));
  const lb = relativeLuminance(hexToRgb(hexB));
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function contrastRgb(a: Rgb, b: Rgb): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function mixRgb(a: Rgb, b: Rgb, weightB: number): Rgb {
  const t = Math.max(0, Math.min(1, weightB));
  return [
    clampChannel(a[0] * (1 - t) + b[0] * t),
    clampChannel(a[1] * (1 - t) + b[1] * t),
    clampChannel(a[2] * (1 - t) + b[2] * t),
  ];
}

function darkenHex(hex: string, factor: number): string {
  const [r, g, b] = hexToRgb(hex);
  const scale = Math.max(0, 1 - factor);
  return rgbToHex([r * scale, g * scale, b * scale]);
}

function ensureContrastAgainstLight(hex: string, target: number): string {
  const base = hexToRgb(hex);
  if (contrastRgb(base, WHITE_RGB) >= target) return hex;
  for (let step = 1; step <= 25; step += 1) {
    const candidate = mixRgb(base, [0, 0, 0], step * 0.04);
    if (contrastRgb(candidate, WHITE_RGB) >= target) return rgbToHex(candidate);
  }
  return "#171717";
}

function ensureContrastAgainstDark(hex: string, target: number): string {
  const base = hexToRgb(hex);
  if (contrastRgb(base, DARK_SURFACE_RGB) >= target) return hex;
  for (let step = 1; step <= 25; step += 1) {
    const candidate = mixRgb(base, WHITE_RGB, step * 0.04);
    if (contrastRgb(candidate, DARK_SURFACE_RGB) >= target) return rgbToHex(candidate);
  }
  return "#fafafa";
}

function pickSolidForeground(hex: string): string {
  const rgb = hexToRgb(hex);
  return contrastRgb(rgb, WHITE_RGB) >= contrastRgb(rgb, DARK_FG_RGB) ? "#ffffff" : "#171717";
}

export function resolveClassicPalette(rawAccent: unknown): ClassicPalette {
  const hex = normalizeHex(rawAccent);
  const [r, g, b] = hexToRgb(hex);

  if (hex === DEFAULT_HEX) {
    const [dr, dg, db] = hexToRgb(DEFAULT_DARK_SOLID);
    return {
      theme: DEFAULT_HEX,
      themeRgb: `${r} ${g} ${b}`,
      hover: darkenHex(DEFAULT_HEX, 0.3),
      active: darkenHex(DEFAULT_HEX, 0.4),
      text: DEFAULT_LIGHT_TEXT,
      solid: DEFAULT_LIGHT_SOLID,
      solidForeground: "#ffffff",
      darkText: DEFAULT_DARK_TEXT,
      darkSolid: DEFAULT_DARK_SOLID,
      darkThemeRgb: `${dr} ${dg} ${db}`,
      darkSolidForeground: "#171717",
      darkHover: DEFAULT_DARK_HOVER,
      darkActive: DEFAULT_DARK_ACTIVE,
    };
  }

  // Target >= 5.2:1 against white/dark surface so text stays >= 4.5:1 on 10–12% soft tinted badges.
  const text = ensureContrastAgainstLight(hex, 5.2);
  const solid = ensureContrastAgainstLight(hex, 4.6);
  const solidForeground = pickSolidForeground(solid);
  const darkText = ensureContrastAgainstDark(hex, 5.2);
  const darkSolid = ensureContrastAgainstDark(hex, 4.6);
  const [dr, dg, db] = hexToRgb(darkSolid);
  const darkSolidForeground = pickSolidForeground(darkSolid);
  const darkHover = rgbToHex(mixRgb(hexToRgb(darkSolid), WHITE_RGB, 0.14));
  const darkActive = rgbToHex(mixRgb(hexToRgb(darkSolid), WHITE_RGB, 0.24));

  return {
    theme: hex,
    themeRgb: `${r} ${g} ${b}`,
    hover: darkenHex(hex, 0.3),
    active: darkenHex(hex, 0.4),
    text,
    solid,
    solidForeground,
    darkText,
    darkSolid,
    darkThemeRgb: `${dr} ${dg} ${db}`,
    darkSolidForeground,
    darkHover,
    darkActive,
  };
}
