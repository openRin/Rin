import { nextTick, onBeforeUnmount, onMounted, type Ref, ref, shallowRef, watchEffect } from "vue";
import { CHART_AXIS_FONT, drawBarChart, resolveChartColors } from "./chart-draw.ts";
import { type ChartLayout, computeChartLayout, hitTestChart } from "./chart-layout.ts";
import {
  buildTooltipData,
  type ChartHitResult,
  type ChartTheme,
  type ChartTooltipData,
} from "./chart-scale.ts";
import type { ChartScaleMode, DashboardChart } from "./model.ts";

export interface CanvasChartInput {
  chart: DashboardChart;
  hidden: ReadonlySet<string>;
  locale: string;
  scale: ChartScaleMode;
  highlightedId: string | null;
  hasData: boolean;
}

export interface TooltipPosition {
  left: number;
  top: number;
}

function detectTheme(): ChartTheme {
  if (typeof document === "undefined") return "light";
  const root = document.documentElement;
  if (root.classList.contains("dark") || root.dataset.theme === "dark") {
    return "dark";
  }
  return "light";
}

export function useCanvasChart(
  canvasRef: Ref<HTMLCanvasElement | null>,
  wrapRef: Ref<HTMLElement | null>,
  tooltipRef: Ref<HTMLElement | null>,
  getInput: () => CanvasChartInput,
) {
  const theme = ref<ChartTheme>(detectTheme());
  const size = ref({ width: 0, height: 0 });
  const hoveredHit = ref<ChartHitResult | null>(null);
  const pointerClient = ref<{ x: number; y: number } | null>(null);
  const tooltip = shallowRef<ChartTooltipData | null>(null);
  const tooltipPos = ref<TooltipPosition>({ left: 0, top: 0 });

  let currentLayout: ChartLayout | null = null;
  let resizeObserver: ResizeObserver | null = null;
  let classObserver: MutationObserver | null = null;
  let drawFrame = 0;

  const updateTheme = () => {
    theme.value = detectTheme();
  };

  const syncSize = () => {
    const el = wrapRef.value;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const width = Math.round(rect.width);
    const height = Math.round(rect.height);
    if (width !== size.value.width || height !== size.value.height) {
      size.value = { width, height };
    }
  };

  const updateTooltipPosition = () => {
    const canvas = canvasRef.value;
    const hit = hoveredHit.value;
    const layout = currentLayout;
    const ptr = pointerClient.value;
    if (!canvas || !hit || !layout || !ptr) return;

    const col = layout.columns[hit.bucketIndex];
    if (!col) return;

    const rect = canvas.getBoundingClientRect();
    const tipEl = tooltipRef.value;
    const tipW = tipEl?.offsetWidth || 210;
    const tipH = tipEl?.offsetHeight || 110;
    const gap = 12;
    const margin = 8;

    const colRight = rect.left + col.x + col.width;
    const colLeft = rect.left + col.x;
    const preferRight = colRight + gap + tipW <= window.innerWidth - margin;
    const rawLeft = preferRight ? colRight + gap : colLeft - gap - tipW;
    const left = Math.max(margin, Math.min(window.innerWidth - tipW - margin, rawLeft));

    const rawTop = ptr.y - Math.min(28, tipH * 0.25);
    const top = Math.max(margin, Math.min(window.innerHeight - tipH - margin, rawTop));
    tooltipPos.value = { left: Math.round(left), top: Math.round(top) };
  };

  const paint = () => {
    const canvas = canvasRef.value;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const { width, height } = size.value;
    if (width <= 0 || height <= 0) return;

    const dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, 3));
    const pixelW = Math.round(width * dpr);
    const pixelH = Math.round(height * dpr);
    if (canvas.width !== pixelW || canvas.height !== pixelH) {
      canvas.width = pixelW;
      canvas.height = pixelH;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const input = getInput();
    if (!input.hasData) {
      currentLayout = null;
      hoveredHit.value = null;
      tooltip.value = null;
      ctx.clearRect(0, 0, width, height);
      return;
    }

    ctx.font = CHART_AXIS_FONT;
    const measureText = (text: string) => ctx.measureText(text).width;
    const layout = computeChartLayout(
      input.chart,
      input.hidden,
      theme.value,
      {
        locale: input.locale,
        scale: input.scale,
        highlightedId: input.highlightedId,
      },
      { width, height },
      measureText,
    );
    currentLayout = layout;

    const hit = hoveredHit.value;
    const validHit = hit && hit.bucketIndex < layout.columns.length ? hit : null;
    drawBarChart(
      ctx,
      layout,
      { hoveredBucketIndex: validHit?.bucketIndex ?? null },
      resolveChartColors(theme.value),
    );

    if (validHit) {
      const data = buildTooltipData(
        input.chart,
        layout.visibleSeries,
        layout.highlightedId,
        validHit,
        input.locale,
      );
      tooltip.value = data && data.rows.length > 0 ? data : null;
      if (tooltip.value) {
        updateTooltipPosition();
        void nextTick(updateTooltipPosition);
      }
    } else {
      tooltip.value = null;
    }
  };

  const schedulePaint = () => {
    cancelAnimationFrame(drawFrame);
    drawFrame = requestAnimationFrame(paint);
  };

  const handlePointer = (event: PointerEvent) => {
    const canvas = canvasRef.value;
    const layout = currentLayout;
    if (!canvas || !layout) return;
    const rect = canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const nextHit = hitTestChart(layout, x, y);
    pointerClient.value = nextHit ? { x: event.clientX, y: event.clientY } : null;

    const prev = hoveredHit.value;
    const changed =
      prev?.bucketIndex !== nextHit?.bucketIndex || prev?.seriesId !== nextHit?.seriesId;
    hoveredHit.value = nextHit;
    if (changed) {
      schedulePaint();
    } else if (nextHit && tooltip.value) {
      updateTooltipPosition();
    }
  };

  const clearHover = () => {
    if (hoveredHit.value === null && tooltip.value === null) return;
    hoveredHit.value = null;
    pointerClient.value = null;
    tooltip.value = null;
    schedulePaint();
  };

  watchEffect(() => {
    // Track reactive dependencies synchronously
    const input = getInput();
    void input.chart;
    void input.hidden;
    void input.locale;
    void input.scale;
    void input.highlightedId;
    void input.hasData;
    void theme.value;
    void size.value;
    schedulePaint();
  });

  const handleOutsidePointerDown = (event: PointerEvent) => {
    if (hoveredHit.value === null) return;
    if (event.target instanceof Node && canvasRef.value?.contains(event.target)) return;
    clearHover();
  };

  onMounted(() => {
    classObserver = new MutationObserver(updateTheme);
    classObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-theme"],
    });

    if (wrapRef.value) {
      syncSize();
      resizeObserver = new ResizeObserver(() => {
        syncSize();
      });
      resizeObserver.observe(wrapRef.value);
    }

    window.addEventListener("scroll", clearHover, { passive: true, capture: true });
    window.addEventListener("pointerdown", handleOutsidePointerDown, { passive: true });
  });

  onBeforeUnmount(() => {
    cancelAnimationFrame(drawFrame);
    classObserver?.disconnect();
    resizeObserver?.disconnect();
    window.removeEventListener("scroll", clearHover, { capture: true });
    window.removeEventListener("pointerdown", handleOutsidePointerDown);
  });

  return {
    theme,
    tooltip,
    tooltipPos,
    handlePointer,
    clearHover,
  };
}
