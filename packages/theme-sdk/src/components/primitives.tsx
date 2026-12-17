/** @jsxImportSource @openrin/theme-sdk */
import {
  type ImageDisplaySize,
  type MediaVariantDTO,
  resolveImageSource,
} from "@openrin/contracts/lite";
import { cx } from "../html.tsx";
import { jsx } from "../jsx-runtime.ts";
import type { SsrNode } from "../types.ts";

export type SpaceToken =
  0 | 1 | 2 | 3 | 4 | 5 | 6 | 8 | "0" | "1" | "2" | "3" | "4" | "5" | "6" | "8";
export type AlignToken = "start" | "center" | "end" | "stretch" | "baseline";
export type JustifyToken = "start" | "center" | "end" | "between";
export type SurfaceVariant = "bordered" | "elevated" | "flat";
export type PaddingToken = "none" | "sm" | "md" | "lg";
export type TextTone = "default" | "muted" | "accent" | "danger" | "success";
export type TextSize = "xs" | "sm" | "md" | "lg" | "xl" | "2xl";
export type TextWeight = "normal" | "medium" | "semibold" | "bold";
export type BadgeTone = "default" | "accent" | "muted" | "success" | "warning";

export interface BasePrimitiveProps {
  as?: string;
  id?: string;
  class?: string;
  role?: string;
  title?: string;
  style?: string;
  "aria-label"?: string;
  "aria-hidden"?: boolean | "true" | "false";
  "aria-current"?: string;
  children?: SsrNode;
  [dataAttr: `data-${string}`]: string | number | boolean | undefined;
}

function buildPassthrough(
  props: BasePrimitiveProps,
  baseClass: string,
  extra?: Record<string, string | number | boolean | undefined>,
  children: SsrNode = props.children,
): Record<string, unknown> {
  const out: Record<string, unknown> = {
    class: cx(baseClass, props.class),
    children,
  };
  if (props.id !== undefined) out.id = props.id;
  if (props.role !== undefined) out.role = props.role;
  if (props.title !== undefined) out.title = props.title;
  if (props.style !== undefined) out.style = props.style;
  if (props["aria-label"] !== undefined) out["aria-label"] = props["aria-label"];
  if (props["aria-hidden"] !== undefined) out["aria-hidden"] = props["aria-hidden"];
  if (props["aria-current"] !== undefined) out["aria-current"] = props["aria-current"];

  const rawProps = props as Record<string, unknown>;
  for (const key in rawProps) {
    if (!Object.hasOwn(rawProps, key)) continue;
    const val = rawProps[key];
    if (key.startsWith("data-") && val !== undefined && val !== false) {
      out[key] = val === true ? "" : val;
    }
  }

  if (extra) {
    for (const key in extra) {
      if (!Object.hasOwn(extra, key)) continue;
      const val = extra[key];
      if (val !== undefined && val !== false) {
        out[key] = val;
      }
    }
  }
  return out;
}

export interface RowProps extends BasePrimitiveProps {
  gap?: SpaceToken;
  align?: AlignToken;
  justify?: JustifyToken;
  wrap?: boolean;
  inline?: boolean;
}

export function Row({ gap = 2, align, justify, wrap, inline, ...rest }: RowProps) {
  return jsx(
    rest.as ?? "div",
    buildPassthrough(rest, "rin-row", {
      "data-gap": String(gap),
      "data-align": align,
      "data-justify": justify,
      "data-wrap": wrap ? "true" : undefined,
      "data-inline": inline ? "true" : undefined,
    }),
  );
}

export interface ColumnProps extends BasePrimitiveProps {
  gap?: SpaceToken;
  align?: AlignToken;
  justify?: JustifyToken;
}

export function Column({ gap = 3, align, justify, ...rest }: ColumnProps) {
  return jsx(
    rest.as ?? "div",
    buildPassthrough(rest, "rin-column", {
      "data-gap": String(gap),
      "data-align": align,
      "data-justify": justify,
    }),
  );
}

export interface GridProps extends BasePrimitiveProps {
  cols?: 1 | 2 | 3 | 4 | "auto";
  gap?: SpaceToken;
}

export function Grid({ cols = 2, gap = 4, ...rest }: GridProps) {
  return jsx(
    rest.as ?? "div",
    buildPassthrough(rest, "rin-grid", {
      "data-cols": String(cols),
      "data-gap": String(gap),
    }),
  );
}

export interface MasonryProps extends BasePrimitiveProps {
  cols?: 1 | 2 | 3;
}

export function Masonry({ cols = 2, ...rest }: MasonryProps) {
  return jsx(
    rest.as ?? "div",
    buildPassthrough(rest, "rin-masonry", {
      "data-cols": String(cols),
    }),
  );
}

export interface ContainerProps extends BasePrimitiveProps {
  size?: "sm" | "md" | "lg" | "xl" | "full";
}

export function Container({ size = "lg", ...rest }: ContainerProps) {
  return jsx(
    rest.as ?? "div",
    buildPassthrough(rest, "rin-container", {
      "data-size": size,
    }),
  );
}

export interface SurfaceProps extends BasePrimitiveProps {
  variant?: SurfaceVariant;
  padding?: PaddingToken;
  interactive?: boolean;
}

export function Surface({
  variant = "bordered",
  padding = "md",
  interactive,
  ...rest
}: SurfaceProps) {
  return jsx(
    rest.as ?? "div",
    buildPassthrough(rest, "rin-surface", {
      "data-variant": variant,
      "data-padding": padding,
      "data-interactive": interactive ? "true" : undefined,
    }),
  );
}

export interface TextProps extends BasePrimitiveProps {
  tone?: TextTone;
  size?: TextSize;
  weight?: TextWeight;
  truncate?: boolean;
  clamp?: 2;
}

export function Text({
  tone = "default",
  size = "sm",
  weight,
  truncate,
  clamp,
  ...rest
}: TextProps) {
  return jsx(
    rest.as ?? "span",
    buildPassthrough(rest, "rin-text", {
      "data-tone": tone,
      "data-size": size,
      "data-weight": weight,
      "data-truncate": truncate ? "true" : undefined,
      "data-clamp": clamp ? String(clamp) : undefined,
    }),
  );
}

export interface ImageProps extends BasePrimitiveProps {
  src: string;
  alt?: string;
  size?: ImageDisplaySize;
  sizes?: string;
  variants?: readonly MediaVariantDTO[];
  loading?: "lazy" | "eager";
  decoding?: "async" | "sync" | "auto";
  referrerpolicy?: string;
}

export function RinImage({
  src,
  alt = "",
  size = "md",
  sizes,
  variants,
  loading = "lazy",
  decoding = "async",
  class: className,
  ...rest
}: ImageProps) {
  const resolved = resolveImageSource(src, { size, variants });
  return jsx("img", {
    ...rest,
    class: className,
    src: resolved.src,
    ...(resolved.srcset ? { srcset: resolved.srcset } : {}),
    ...(resolved.srcset && sizes ? { sizes } : {}),
    alt,
    loading,
    decoding,
    ...(resolved.originalSrc && resolved.originalSrc !== resolved.src
      ? { "data-rin-original-src": resolved.originalSrc }
      : {}),
  });
}

export const Image = RinImage;

export interface AvatarProps extends BasePrimitiveProps {
  src?: string | null;
  alt?: string;
  name?: string;
  size?: "sm" | "md" | "lg";
}

export function Avatar({ src, alt, name, size = "sm", ...rest }: AvatarProps) {
  const initial = (name?.trim().slice(0, 1) || "?").toUpperCase();
  return jsx(
    rest.as ?? "span",
    buildPassthrough(
      rest,
      "rin-avatar",
      {
        "data-size": size,
        "aria-hidden": src ? undefined : "true",
      },
      src ? <RinImage src={src} alt={alt ?? name ?? ""} size="xs" /> : initial,
    ),
  );
}

export interface BadgeProps extends BasePrimitiveProps {
  tone?: BadgeTone;
}

export function Badge({ tone = "default", ...rest }: BadgeProps) {
  return jsx(
    rest.as ?? "span",
    buildPassthrough(rest, "rin-badge", {
      "data-tone": tone,
    }),
  );
}

export function Spacer({ class: className }: { class?: string }) {
  return <span class={cx("rin-spacer", className)} aria-hidden="true" />;
}
