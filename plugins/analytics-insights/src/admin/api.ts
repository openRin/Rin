import { apiRequest } from "@openrin/admin-runtime";
import type {
  AnalyticsCompactResponseDTO,
  AnalyticsGranularity,
  AnalyticsGroupBy,
  AnalyticsRecentEventsResponseDTO,
  AnalyticsStorageStatsDTO,
  AnalyticsTimeseriesResponseDTO,
} from "@openrin/blog-core/contracts";

export const analyticsInsightsApi = {
  async getTimeseries(params: {
    startAt: number;
    endAt: number;
    granularity: AnalyticsGranularity;
    groupBy: AnalyticsGroupBy;
  }): Promise<AnalyticsTimeseriesResponseDTO> {
    const query = new URLSearchParams({
      startAt: String(params.startAt),
      endAt: String(params.endAt),
      granularity: params.granularity,
      groupBy: params.groupBy,
    });
    return apiRequest<AnalyticsTimeseriesResponseDTO>(
      `/api/v1/plugins/analytics-insights/timeseries?${query.toString()}`,
    );
  },

  async getStorage(): Promise<AnalyticsStorageStatsDTO> {
    return apiRequest<AnalyticsStorageStatsDTO>("/api/v1/plugins/analytics-insights/storage");
  },

  async getRecentEvents(params?: {
    limit?: number;
    beforeId?: number;
    metric?: "all" | "visit" | "comment";
    search?: string;
  }): Promise<AnalyticsRecentEventsResponseDTO> {
    const query = new URLSearchParams();
    if (params?.limit !== undefined) query.set("limit", String(params.limit));
    if (params?.beforeId !== undefined) query.set("beforeId", String(params.beforeId));
    if (params?.metric) query.set("metric", params.metric);
    if (params?.search?.trim()) query.set("search", params.search.trim());
    const qs = query.toString();
    return apiRequest<AnalyticsRecentEventsResponseDTO>(
      `/api/v1/plugins/analytics-insights/recent${qs ? `?${qs}` : ""}`,
    );
  },

  async compactStorage(): Promise<AnalyticsCompactResponseDTO> {
    return apiRequest<AnalyticsCompactResponseDTO>("/api/v1/plugins/analytics-insights/compact", {
      method: "POST",
    });
  },
};
