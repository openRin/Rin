import { BarChart } from "echarts/charts";
import { GridComponent, TooltipComponent } from "echarts/components";
import { type EChartsType, init as initChart, use as registerChartModules } from "echarts/core";
import { CanvasRenderer } from "echarts/renderers";
import { onBeforeUnmount, onMounted, type Ref, ref, watchEffect } from "vue";
import type { ChartTheme, DashboardChartOption } from "./chart-option.ts";

registerChartModules([BarChart, GridComponent, TooltipComponent, CanvasRenderer]);

function detectTheme(): ChartTheme {
  if (typeof document !== "undefined" && document.documentElement.classList.contains("dark")) {
    return "dark";
  }
  if (
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-color-scheme: dark)").matches
  ) {
    return "dark";
  }
  return "light";
}

export function useCanvasChart(
  container: Ref<HTMLElement | null>,
  getOption: (theme: ChartTheme) => DashboardChartOption,
) {
  const theme = ref<ChartTheme>(detectTheme());
  let chart: EChartsType | null = null;
  let observer: ResizeObserver | null = null;
  let classObserver: MutationObserver | null = null;
  let media: MediaQueryList | null = null;
  let resizeFrame = 0;

  const updateTheme = () => {
    theme.value = detectTheme();
  };

  onMounted(() => {
    media = window.matchMedia("(prefers-color-scheme: dark)");
    media.addEventListener("change", updateTheme);

    classObserver = new MutationObserver(updateTheme);
    classObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });

    if (!container.value) return;
    chart = initChart(container.value);
    observer = new ResizeObserver(() => {
      cancelAnimationFrame(resizeFrame);
      resizeFrame = requestAnimationFrame(() => chart?.resize());
    });
    observer.observe(container.value);
  });

  watchEffect(() => {
    if (!chart) return;
    chart.setOption(getOption(theme.value), { notMerge: true, lazyUpdate: true });
  });

  onBeforeUnmount(() => {
    cancelAnimationFrame(resizeFrame);
    media?.removeEventListener("change", updateTheme);
    classObserver?.disconnect();
    observer?.disconnect();
    chart?.dispose();
    chart = null;
  });

  return { theme };
}
