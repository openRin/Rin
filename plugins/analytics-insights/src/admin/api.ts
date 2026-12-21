import { apiRequest } from "@openrin/admin-runtime";
import type {
  AnalyticsCompactResponseDTO,
  AnalyticsGranularity,
  AnalyticsGroupBy,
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

  async compactStorage(): Promise<AnalyticsCompactResponseDTO> {
    return apiRequest<AnalyticsCompactResponseDTO>("/api/v1/plugins/analytics-insights/compact", {
      method: "POST",
    });
  },
};
