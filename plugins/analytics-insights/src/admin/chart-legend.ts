import type { DashboardChartSeries } from "./model.ts";

export const DEFAULT_VISIBLE_SERIES = 6;
export const LEGEND_PANEL_THRESHOLD = 4;
export const LEGEND_SEARCH_THRESHOLD = 8;

export function buildInitialHiddenSeries(
  series: readonly DashboardChartSeries[],
  limit = DEFAULT_VISIBLE_SERIES,
): ReadonlySet<string> {
  const hidden = new Set<string>();
  let visibleCount = 0;
  for (const item of series) {
    if (visibleCount >= limit) hidden.add(item.id);
    else visibleCount += 1;
  }
  return hidden;
}

export function filterLegendSeries(
  series: readonly DashboardChartSeries[],
  query: string,
): DashboardChartSeries[] {
  const term = query.trim().toLowerCase();
  if (!term) return [...series];
  return series.filter(
    ({ name, id, sublabel }) =>
      name.toLowerCase().includes(term) ||
      id.toLowerCase().includes(term) ||
      (sublabel?.toLowerCase().includes(term) ?? false),
  );
}

export function isSoloSeries(
  series: readonly DashboardChartSeries[],
  hidden: ReadonlySet<string>,
  id: string,
): boolean {
  return (
    !hidden.has(id) &&
    countVisibleSeries(series, hidden) === 1 &&
    series.some((item) => item.id === id)
  );
}

export function soloChartSeries(
  series: readonly DashboardChartSeries[],
  hidden: ReadonlySet<string>,
  id: string,
  defaultLimit = DEFAULT_VISIBLE_SERIES,
): ReadonlySet<string> {
  if (isSoloSeries(series, hidden, id)) {
    return buildInitialHiddenSeries(series, defaultLimit);
  }
  return new Set(series.filter((item) => item.id !== id).map((item) => item.id));
}

export function selectAllChartSeries(): ReadonlySet<string> {
  return new Set();
}

export function clearChartSeries(series: readonly DashboardChartSeries[]): ReadonlySet<string> {
  return new Set(series.map(({ id }) => id));
}

export function countVisibleSeries(
  series: readonly DashboardChartSeries[],
  hidden: ReadonlySet<string>,
): number {
  return series.reduce((count, { id }) => count + Number(!hidden.has(id)), 0);
}
