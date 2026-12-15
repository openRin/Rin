/** @jsxImportSource @openrin/theme-sdk */
import type { IconNode } from "lucide";
import { jsx } from "../jsx-runtime.ts";

export type { IconNode };

export interface IconProps {
  icon: IconNode;
  size?: number;
  strokeWidth?: number;
  class?: string;
  "aria-label"?: string;
}

export function Icon({
  icon,
  size = 16,
  strokeWidth = 2,
  class: className,
  "aria-label": ariaLabel,
}: IconProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width={strokeWidth}
      stroke-linecap="round"
      stroke-linejoin="round"
      class={className}
      aria-label={ariaLabel}
      aria-hidden={ariaLabel ? undefined : "true"}
    >
      {icon.map(([tag, attrs]) => jsx(tag, attrs))}
    </svg>
  );
}
