export interface RoundedRectPathContext {
  moveTo: (x: number, y: number) => void;
  arcTo: (x1: number, y1: number, x2: number, y2: number, radius: number) => void;
  closePath: () => void;
}

export function normalizeRadiusRatio(ratio?: number): number {
  if (ratio === undefined || !Number.isFinite(ratio) || ratio <= 0) {
    return 0;
  }
  return Math.min(0.5, ratio);
}

export function traceRoundedRectPath(
  ctx: RoundedRectPathContext,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const maxRadius = Math.max(0, Math.min(width, height) / 2);
  const r = Number.isFinite(radius) ? Math.max(0, Math.min(maxRadius, radius)) : 0;

  ctx.moveTo(x + r, y);
  ctx.arcTo(x + width, y, x + width, y + height, r);
  ctx.arcTo(x + width, y + height, x, y + height, r);
  ctx.arcTo(x, y + height, x, y, r);
  ctx.arcTo(x, y, x + width, y, r);
  ctx.closePath();
}
