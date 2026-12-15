import { defineAsyncComponent } from "vue";

export const ANALYTICS_INSIGHTS_PLUGIN_ID = "analytics-insights";

export const AnalyticsInsightsPanel = defineAsyncComponent(
  () => import("./AnalyticsInsightsPanel.vue"),
);
