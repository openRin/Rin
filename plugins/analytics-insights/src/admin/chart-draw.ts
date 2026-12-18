import type { ChartLayout } from "./chart-layout.ts";
import type { ChartTheme } from "./chart-scale.ts";

export interface ChartDrawColors {
  textMuted: string;
  divider: string;
  axisLine: string;
  hoverBand: string;
}

export interface ChartDrawState {
  hoveredBucketIndex: number | null;
}

export const CHART_AXIS_FONT =
  '11px ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

export function resolveChartColors(theme: ChartTheme): ChartDrawColors {
  const dark = theme === "dark";
  let textMuted = dark ? "#a1a1aa" : "#71717a";
  if (typeof document !== "undefined" && typeof getComputedStyle === "function") {
    const computed = getComputedStyle(document.documentElement);
    const tokenMuted = computed.getPropertyValue("--rin-text-muted").trim();
    if (tokenMuted) textMuted = tokenMuted;
  }
  return {
    textMuted,
    divider: dark ? "rgba(255, 255, 255, 0.08)" : "rgba(24, 24, 27, 0.08)",
    axisLine: dark ? "rgba(255, 255, 255, 0.14)" : "rgba(24, 24, 27, 0.14)",
    hoverBand: dark ? "rgba(255, 255, 255, 0.06)" : "rgba(24, 24, 27, 0.045)",
  };
}

function fillRoundedTopRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.max(0, Math.min(radius, width / 2, height));
  if (r <= 0.25) {
    ctx.fillRect(x, y, width, height);
    return;
  }
  ctx.beginPath();
  ctx.moveTo(x, y + height);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height);
  ctx.closePath();
  ctx.fill();
}

export function drawBarChart(
  ctx: CanvasRenderingContext2D,
  layout: ChartLayout,
  state: ChartDrawState,
  colors: ChartDrawColors,
): void {
  const { width, height, plot, yTicks, xTicks, columns, bars, highlightedId } = layout;
  ctx.clearRect(0, 0, width, height);
  if (width <= 0 || height <= 0 || columns.length === 0) return;

  ctx.save();
  ctx.font = CHART_AXIS_FONT;
  ctx.lineWidth = 1;

  // 1. Horizontal Y-axis gridlines & labels
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (let i = 0; i < yTicks.length; i += 1) {
    const tick = yTicks[i];
    if (!tick) continue;
    const crispY = Math.floor(tick.y) + 0.5;
    ctx.strokeStyle = i === 0 ? colors.axisLine : colors.divider;
    ctx.beginPath();
    ctx.moveTo(plot.left, crispY);
    ctx.lineTo(plot.right, crispY);
    ctx.stroke();

    ctx.fillStyle = colors.textMuted;
    ctx.fillText(tick.label, plot.left - 8, tick.y);
  }

  // 2. Subtle hover column band behind bars
  if (state.hoveredBucketIndex !== null) {
    const hoveredCol = columns[state.hoveredBucketIndex];
    if (hoveredCol) {
      ctx.fillStyle = colors.hoverBand;
      ctx.fillRect(hoveredCol.x, plot.top, hoveredCol.width, plot.height);
    }
  }

  // 3. Stacked / grouped bars
  const hasColumnHover = state.hoveredBucketIndex !== null && highlightedId === undefined;
  for (const bar of bars) {
    const hoverDim = hasColumnHover && bar.bucketIndex !== state.hoveredBucketIndex ? 0.78 : 1;
    ctx.globalAlpha = bar.opacity * hoverDim;
    ctx.fillStyle = bar.color;
    if (bar.roundTop) {
      fillRoundedTopRect(ctx, bar.x, bar.y, bar.width, bar.height, 3);
    } else {
      ctx.fillRect(bar.x, bar.y, bar.width, bar.height);
    }
  }
  ctx.globalAlpha = 1;

  // 4. X-axis labels (clamped to plot bounds so edges never clip)
  ctx.fillStyle = colors.textMuted;
  ctx.textBaseline = "top";
  const labelY = plot.bottom + 7;
  for (const tick of xTicks) {
    const halfW = ctx.measureText(tick.label).width / 2;
    if (tick.x - halfW < plot.left) {
      ctx.textAlign = "left";
      ctx.fillText(tick.label, plot.left, labelY);
    } else if (tick.x + halfW > plot.right) {
      ctx.textAlign = "right";
      ctx.fillText(tick.label, plot.right, labelY);
    } else {
      ctx.textAlign = "center";
      ctx.fillText(tick.label, tick.x, labelY);
    }
  }

  ctx.restore();
}
