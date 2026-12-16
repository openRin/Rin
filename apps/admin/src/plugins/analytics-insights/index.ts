import { RinCard } from "@openrin/ui";
import { defineAsyncComponent, h } from "vue";
import AdminSkeleton from "../../components/AdminSkeleton.vue";

export const ANALYTICS_INSIGHTS_PLUGIN_ID = "analytics-insights";

const InsightsLoadingCard = {
  setup() {
    return () =>
      h(
        RinCard,
        { variant: "elevated", padding: "md" },
        { default: () => h(AdminSkeleton, { variant: "inline" }) },
      );
  },
};

export const AnalyticsInsightsPanel = defineAsyncComponent({
  loader: () => import("./AnalyticsInsightsPanel.vue"),
  loadingComponent: InsightsLoadingCard,
  delay: 0,
});
